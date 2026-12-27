---
title: StitchGram TypeScript SDK
description: Install the client, choose the credential for a job and reconcile uncertain bot actions.
status: active
created: 2026-12-12 12:13 +04:00
updated: 2026-12-26 20:23 +04:00
type: architecture
---

# StitchGram TypeScript SDK

`@stitchgram/sdk` calls a running [StitchGram service](stitchkit-foundation.md) over HTTP. It never loads a Telegram session or reads local profiles. Supply the service origin and a credential from your own secret store.

## Install

Install the package with its two peers.

```sh
bun add @stitchgram/sdk stitchkit zod   # or: npm install
```

Each [release](https://github.com/max-listov/stitchgram/releases/latest) has the same archive as `stitchgram-sdk-<version>.tgz`, covered by the signed `SHA256SUMS`. To install it without npm, give its address in place of the name.

```sh
bun add https://github.com/max-listov/stitchgram/releases/download/v<release>/stitchgram-sdk-<version>.tgz stitchkit zod
```

The SDK has its own version, which changes only with its contents. The description of the product in `@stitchgram/sdk/product` has the public keys of the release that it came with. An older SDK can refuse a release that a newer key signed.

### Build it from the source

```sh
bun install --frozen-lockfile
bun run sdk:pack
```

The archive is in `dist/sdk/`, and it appears there only when every check has passed. The command prints its SHA-256. Use `bun run sdk:verify` for the same checks without an archive.

The `sdk` section of the [shared manifest](../../packages/shared/package.json) owns the version and the peer ranges. The workspace dependencies select the versions used to build and test it. The packer rejects an installed peer outside the declared range. Review compatibility before changing a range, and raise the version when the contents change.

## Try a local build

Run these commands in the producer checkout to test a change across projects on the same machine.

```sh
bun run dev:sdk
bun run dev:sdk:status
```

The [development builder](../../packages/shared/scripts/dev-sdk.ts) uses StitchDevKit's `computeSdkContentHash` and `publishDevSdk`, and the same package checks as `sdk:pack`. It writes a private archive and `current.json` under `~/.cache/stitchgram/dev-sdk/`. A matching, intact archive is reused. Changes to shared source (including type declarations), packaging scripts, package configuration or the checked tool versions invalidate the cache. Status exits nonzero for `absent`, `broken` or `stale`.

The producer never edits another checkout. To try the archive, use `manifest.tarball` from the build report in a disposable consumer with the same peers. StitchDevKit consumers can use `useDevSdkInConsumer`, reinstall, test, then call `restoreDevSdkInConsumer` and reinstall. Keep the relative, versioned archive from `sdk:pack` in shared manifests and lockfiles. The local cache rotates.

## Choose a client

| Credential | Client | Methods |
| --- | --- | --- |
| Operator | `createStitchGramClient` | `account` exposes the [54 account operations](account-operations.md). `keys` exposes `list`, `issue`, `update`, `revoke` and `approvals`. `testAdmin` exposes `grants`, `issue`, `update`, `revoke` and `audit`. `activity` exposes `list`, `overview`, `access`, `peers` and `photo`. |
| [Chat key](chat-keys.md) | `createStitchGramKeyClient` | `account` exposes the 22 operations that a chat key can use. `key` exposes `status` and `approval`. |
| One bot grant | `createStitchGramTestClient` | `test` exposes only `status`, `run` and `receipt`. |

Pass `account` to use one of [several accounts](several-accounts.md). Without it, the main account answers.

Pass `client` to name your application in the [activity journal](activity-journal.md). It is a label for the operator and grants nothing. Without it, the service can name only a process on its own computer.

```ts
createStitchGramClient({ baseUrl, token, client: { app: "release-notes", version: "2.1.0" } });
```

Keep the operator token in a trusted process. Use HTTPS for remote origins. An origin has no credentials, path, query string or fragment. A bearer credential is sent only on the request to that origin. Redirects are disabled. A custom `fetch` implementation must honor the supplied request options.

### Read one page

```ts
import { createStitchGramClient } from "@stitchgram/sdk"

export async function page(baseUrl: string, token: string, channel: string, signal?: AbortSignal) {
  const client = createStitchGramClient({ baseUrl, token, timeoutMs: 15_000 })
  const { messages, nextOffsetId } = await client.account.iterMessages(
    { channel, limit: 20 }, { signal },
  )
  return { messages, nextOffsetId }
}
```

Each message has its [author, topic and the message that it answers](account-operations.md#what-a-message-says). A null cursor ends the history. File operations take absolute paths on the service host, outside its checkout. The operator's grants are available through `client.testAdmin.grants()`. When issuing a [bot grant](scoped-testing.md), pass the returned token directly to the intended runner through a private channel. It is returned once.

### Ask before writing

A chat key can need the owner's approval for each write. The refusal then has an `approvalId`. Wait for the decision with it and never send the message again: the service sends it after the approval.

```ts
import { createStitchGramKeyClient, StitchGramError } from "@stitchgram/sdk"

export async function say(baseUrl: string, token: string, channel: string, message: string) {
  const { account, key } = createStitchGramKeyClient({ baseUrl, token })
  try {
    await account.sendMessage({ channel, message })
    return "succeeded"
  } catch (error) {
    if (!(error instanceof StitchGramError) || !error.approvalId) throw error
    const { state } = await key.approval({ id: error.approvalId, waitSeconds: 60 })
    return state
  }
}
```

`waiting` means that the owner has not answered yet. Call `key.approval` again, or `key.withdraw` when you no longer want the write.

### Reconcile a bot action

```ts
import { createStitchGramTestClient, StitchGramError } from "@stitchgram/sdk"

export async function lookup(baseUrl: string, token: string, actionKey: string) {
  const { test } = createStitchGramTestClient({ baseUrl, token })
  try {
    const { receipt } = await test.receipt({ actionKey })
    return receipt
  } catch (error) {
    if (error instanceof StitchGramError && error.kind === "http") {
      throw new Error(error.code, { cause: error })
    }
    throw error
  }
}
```

Keep one stable `actionKey` per logical action. A write can have reached Telegram even when delivery of its response failed. Consult the receipt under the same grant and key before acting again. A null receipt means no receipt was found. `running` and `unknown` are distinct from success. Never replay an uncertain effect under a new key.

## Requests and errors

- Each method accepts the contract input and an optional second argument `{ signal }`. For a zero-input request with cancellation, use `test.status({}, { signal })`. Without options, `test.status()` is sufficient.
- Every client validates the input and applies schema defaults before dispatch. StitchKit handles routing, deadlines and output validation. The service independently validates each request and authorizes its effects.
- The default deadline is 30 seconds. Set `timeoutMs` on the client. Some operations have a deadline of their own: `waitForMessage` 75 seconds, `saveHistory` and `downloadMedia` 10 minutes, `transcribeMessages` one hour. Calls make no automatic retries.
- `StitchGramError.kind` distinguishes `configuration`, `input`, `http`, `output`, `timeout`, `aborted` and `transport`. The HTTP refusal carries its status and a validated code for a structured 4xx. Other HTTP failures use `STITCHGRAM_HTTP_ERROR`, with the two exceptions in the next item. A local error has status zero. Avoid logging tokens, action text or upstream bodies.
- A 503 with `TELEGRAM_UNAVAILABLE` or `APPLICATION_NOT_ACCEPTING` means that the service refused the call before sending it to Telegram. An operation with several steps, such as publishing a folder, may already have completed earlier ones. Inspect the destination before repeating it.
- `retryAfterMs` is set when Telegram asks for a pause (`TELEGRAM_RETRY_AFTER`). The SDK does not wait or retry for you. A bot action reports the same pause in its result.
- `reason` is Telegram's own name for a refusal that you can act on, such as `CHAT_ADMIN_REQUIRED`. It comes with `TELEGRAM_READ_REFUSED` and `TELEGRAM_WRITE_REFUSED`. For any other refusal it is absent, and the service log has the cause.
- `approvalId` is set only for `APPROVAL_REQUIRED`.
- `fields` lists the paths of the rejected fields for an `input` error. It omits their values and the names of unknown keys.
- Import `telegramInputs` and `telegramOutputs` from `@stitchgram/sdk/telegram`. [Bot schemas and types](../../packages/shared/src/testing.ts) live in `@stitchgram/sdk/testing`. An application that installs StitchGram imports `product` from `@stitchgram/sdk/product`: the repository, the command and the public key of the releases. Relays can use `testGrantDraft` and `testPublicAction` to keep operator identity and button intent under their own control.

SDK 0.8.2 requires StitchKit `>=0.147.0 <0.153.0`. Its account overview names the `problem` of an account that does not connect, so `activity.overview` needs the service 0.6.0 or newer. Its typed JSON POST adapter prepares each input once and sends the validated value with defaults applied. The clients retain separate credentials, cancellation and error handling.

The [package builder](../../packages/shared/scripts/package-sdk.ts) checks the installed exports under Node and Bun. StitchKit checks forbidden imports in declarations and in the browser dependency graph, including installed peers. It bundles each of the three entry points and loads it in an isolated context without Node or DOM globals. Keep operator tokens out of browser code.

Edit the [consumer example](../../packages/shared/scripts/sdk-consumer-probe.ts) as ordinary TypeScript. For local feedback, `bun run check` resolves its three imports to the shared sources. For delivery, `bun run sdk:verify` copies the example alone into an isolated installation. StitchKit checks the installed peer versions and compiles the example against the archive's exports in both bundler and NodeNext mode. An unexpected success on a line marked `@ts-expect-error` fails the check.
