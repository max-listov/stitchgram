---
title: StitchGram runtime and StitchKit contracts
description: How one managed Telegram session serves HTTP, CLI and MCP requests and reports uncertain outcomes.
status: active
created: 2026-12-12 11:41 +04:00
updated: 2026-12-26 17:35 +04:00
type: architecture
---

# StitchGram runtime and StitchKit contracts

One service process owns one Telegram user session. It accepts HTTP requests, including MCP over HTTP. The CLI calls that service. An application that only needs the archive library can import `@stitchgram/core` without loading credentials or connecting to Telegram.

## Request path

| Layer | Responsibility |
| --- | --- |
| [Account contract](../../packages/shared/src/contract.ts) | Define the 54 [account operations](account-operations.md) with named Zod inputs and outputs, transport exposure and effect metadata |
| [Bot test contracts](../../packages/shared/src/testing.ts) | Define four account-level grant operations and three scoped runner operations |
| [Chat key contracts](../../packages/shared/src/keys.ts) | Define six owner operations on [keys for chosen chats](chat-keys.md), two operations of the holder, and the account operations that a key can reach |
| [TypeScript SDK](sdk.md) | Derive separate clients from the same contracts, check inputs and responses, and keep credentials scoped to one service origin |
| [Activity contract](../../packages/shared/src/activity.ts) | Define the operator reads of the [activity journal](activity-journal.md), its live feed and profile photos |
| [Services](../../packages/core/src/service) | Implement reads, publication, mutations, content, archives and copies using the managed Telegram client |
| [Server](../../packages/core/src/server/surface.ts) | Bind services to HTTP and mount the MCP handler at `/mcp` on the same listener |
| [Programs](../../packages/core/src/programs) | Tell a program of the same user, over a local socket, [what an agent did](activity-journal.md#steps-for-a-program-that-shows-the-conversation). No account operation is open there. |
| [CLI](../../packages/core/src/cli/remote.ts) | Use `implementRemote` with a selected HTTP profile. Static help needs no account or profile. |

StitchKit's `implement` binds each contract to the corresponding service. Both `createServer` and `createMcpHandler` dispatch to these implementations. The CLI uses `createCli`, plus local commands for writing profiles and managing the optional [macOS app](mac-app.md). MCP and `stitchgram --help` give an agent the same [instructions](../../packages/core/src/core/instructions.ts). The operation catalog covers the application features listed in the contracts. `readApi` and `callApi` reach the [approved methods](account-operations.md#call-any-other-method) of Telegram's TL API.

The server imports the MCP adapter from `stitchkit/tools/mcp`. This entry point needs no AI SDK. The CLI uses the remote contract without embedding the Telegram client, MCP server or AI SDK. The [core](../../packages/core/package.json) and [shared](../../packages/shared/package.json) manifests declare the StitchKit dependency.

## Session lifecycle

This section describes the main account. [Other accounts](several-accounts.md) have the same lifecycle without a listener, and start in the background.

The [application](../../packages/core/src/core/application.ts) manages the Telegram client, bounded operations and HTTP listener. An enabled event configuration adds a directory inbox and an optional intake handler.

1. The operator signs in with `setup` or `login`. One [sign-in](../../packages/core/src/operator/sign-in.ts) asks its questions through a [conversation](../../packages/core/src/operator/conversation.ts), which the terminal and the app each draw. The sign-in of an existing account stops a background service first and starts it again, also after a cancel or a failure. The session of a new account has no other user, so the service works until that sign-in is complete. The answers never appear in the terminal or in a log. The API ID and hash are stored when Telegram has accepted them, the session after the complete sign-in.
2. The service requires an existing authorized session. A missing session, a locked keychain, I/O failures and an unauthorized account stop startup. A permission failure must never trigger a new login.
3. The client connects, verifies authorization and [saves the session](#where-the-session-is-kept). The server warms the peer cache from dialogs before listening. Failed startup cleans up the client.
4. The operation runner admits up to four simultaneous operations without a waiting queue. Excess account requests receive HTTP 503. A caller that stops waiting cannot free a permit for work still running. `waitForMessage` runs in a separate lane of 16 waits, which a stop ends at once.
5. Shutdown stops intake and closes the HTTP and MCP handlers. It allows 15 seconds to drain and a further 5 seconds for forced cleanup. Choose a process supervisor timeout that accommodates both phases.

Graceful and forced cleanup share one destroy promise per client instance. A managed restart creates a new cancellation controller and admission boundary. Check which process owns the listener and session before starting an instance manually. Supervisor configuration applies only when that supervisor actually manages the process.

### Where the session is kept

Whoever has the session has the account, without a code and without the password. [One module](../../packages/core/src/core/session.ts) reads and writes it.

| System | Place |
| --- | --- |
| macOS | The login keychain, under the name `StitchGram`. There is no file. |
| Linux | A file with mode `0600` beside the configuration, written atomically. The service does not start when another user could have read or placed it. |

macOS encrypts the keychain and gives the item only to the program that saved it, also after an update of that program. For any other program macOS asks you first. A copy of the disk or a backup is useless without your login password. This is not a wall against a program that runs as you: it can start StitchGram itself.

The installed program contains Bun. A program that runs as you can start it with its own code and ask for the item in its name. The keychain protects a copied disk and keeps out other programs that ask directly. It does not protect from a program that runs as you.

Versions up to 0.3.1 used a file on macOS too. The next start copies its session into the keychain. The file goes when the service is ready, so an update that fails can go back.

The name of the item contains the folder with the configuration. On Linux, sign in again after you move a checkout. If you delete the folder by hand, the item stays: use `stitchgram logout --confirm` first.

On Linux, systemd starts the installed program with `stitchgram serve`. On macOS, launchd starts it through `~/.local/libexec/StitchGram Service.app`, which gives the service its name and icon and keeps it out of the list of apps. The program carries this app, signed and notarized. Its launcher starts only this program: it checks the developer and the identifier of the signature. Until version 0.7.2 the program was the service itself: the next installation or update moves it, and puts the old service back when the new one does not answer. A program that was built without the app still runs as its own service. The [manager](../../packages/core/src/host/manager.ts) refuses to change a service that runs another program or belongs to another installation. On macOS it also refuses to work with a changed `HOME`, because launchd has one list of services for the user. An installation leaves a service alone that is current and answers, and starts one again that does not.

On macOS a checkout [builds and installs](../../packages/core/scripts/mac-installation.ts) the same program, so there is one kind of service. launchd runs `~/.local/libexec/StitchGram Service.app/Contents/MacOS/stitchgram-launcher`, and that starts `~/.local/libexec/com.stitchgram.service.programs/stitchgram-service serve`. This file is the installed program under the name that the list of processes shows. The definition is `~/Library/LaunchAgents/com.stitchgram.service.plist`, with `AssociatedBundleIdentifiers: ["com.stitchgram.service"]` and `ExitTimeOut: 25`. The launcher requires `launchd` as its parent (`ppid == 1`), forwards termination signals, and stays alive as the responsible process for macOS Login Items and privacy attribution.

The program is signed as `com.stitchgram.cli` and not as the app of the service. Whoever starts it directly, also with a variable that turns it into Bun, gets a program without the rights of the service. It loads only native files with its own signature. Every program of the person can write a job for launchd that names the launcher. The launcher therefore starts the program only with `serve`, in `/`, and takes no `PATH` and no unknown variable from the job. The command [`transcribe`](../../packages/core/src/archive/transcribe.ts) belongs to the person, so it runs without the rights of the service, and macOS asks for it separately.

`bun run service:verify` checks the names of the processes, the code signature, sealed icon, responsible PID, single listener/session owner and authenticated HTTP/CLI health. It fails when a process of the service has another name, for example `bun`. BTM attribution is a separate check, `-- --login-item`, because macOS asks for an administrator password to read it. Without it the result says `checked: false`.

On Linux, the [systemd unit](../../packages/core/src/linux/systemd.ts) runs the server directly in the user's manager. It restarts after any exit and allows 25 seconds to stop. The installation enables lingering for the user, so the service starts at boot.

### Connection and recovery

The [connection adapter](../../packages/core/src/telegram/connection.ts) lets the SDK retry connections indefinitely. It handles individual TCP timeouts, sequential attempts and exponential backoff capped at 16 seconds. Destroying the client stops recovery. The service uses one client throughout.

Authenticated `GET /` includes a `telegram` snapshot. The scoped `POST /test/status` returns `connection` alongside the grant. These snapshots read the SDK's current transport state without making a Telegram RPC. They remain available during a disconnect and omit the session, provider endpoint and message content.

The snapshot records the observed connection flag, timestamp and state. States include disconnected, connecting, connected, reconnecting and dead. The service logs a loss of the connection and its return, with the duration of each. A connected transport alone proves neither current account authorization nor completion of a particular action.

## Access and data boundaries

The [authorization policy](../../packages/core/src/server/principal.ts) derives the principal from the HTTP credential before dispatch. HTTPS deployments must preserve the authorization header. The service accepts Bearer authentication or `X-Api-Token`. MCP uses the transport principal. Client-supplied metadata cannot grant access.

- The account credential authorizes account operations and grant management.
- A [chat key](chat-keys.md) authorizes a fixed set of account operations on its own chats. One [guard](../../packages/core/src/access/key-guard.ts) in front of the account service checks this for HTTP and MCP.
- A valid [scoped credential](scoped-testing.md) authorizes only runner operations on its own grant.
- The root route returns readiness and catalog information to the operator and to bot grants. It is closed to chat keys. Knowing an endpoint gives no permission to invoke it.

With an explicit `API_AUTH_TOKEN` the service uses that operator key. If the value is empty, startup accepts only `127.0.0.1` or `localhost`, then loads or creates `~/.config/stitchgram/operator.key`. **Authenticated access is still mandatory.**

The bootstrap process checks the key file's owner and permissions, then creates or updates the local CLI profile. A different nonempty token or incompatible local destination fails startup. Profiles belong in a private directory with mode `0700` and files with mode `0600`. An explicitly missing profile causes an error.

### Destination policy

The [send policy](../../packages/core/src/telegram/send-policy.ts) resolves the username first, then checks the personal recipient's numeric ID against `replyAllowlist` in the `watch.json` of the account when the guard is enabled. Saved Messages are permitted. Without a file the guard is enabled and the list is empty. The installed [macOS app](mac-app.md#manage-access) can change this list after the owner confirms. The operator key alone cannot.

Every operation that reaches a person shares this destination check, including edits, reactions, polls, buttons, invitations to a group and those [methods called by name](account-operations.md#call-any-other-method) that speak to a person. Drafts, reading marks and deletions are not checked. Deletion, forwarding, channel copies and member changes also require explicit confirmation. The guard for private recipients is separate from [incoming event delivery](durable-events.md).

### Request and file limits

| Request | Limit enforced by StitchGram |
| --- | --- |
| Account history page | 100 messages |
| Album | 10 files |
| Delete or forward | 50 IDs per call |
| Members page | 200 people |
| Wait for a message | 60 seconds, 16 at once |
| Default HTTP JSON body | 1 MiB |
| Scoped action JSON body | 10 MiB for `/test/run` |

The CLI can tabulate and count fields in a returned collection. History reads preserve available messages, literal text and entities, and [describe the author, topic and answered message](account-operations.md#what-a-message-says) of each. Telegram's own object comes with `raw: true`. A missing requested ID can be absent from the result. The CLI's display options limit what appears in the terminal.

File operations require an explicit absolute path on the service host. The [path guard](../../packages/core/src/core/paths.ts) rejects paths in the checkout and checks existing ancestors through symlinks. Publication metadata must keep its media inside the selected folder. Grant the service operating-system access only to files the operator intends it to handle.

StitchKit atomic file operations publish checkpoint, metadata and export files individually. An exclusive lock protects [archive mutations](channel-archive.md) and batched media downloads. `downloadMedia` names saved attachments `<messageId>.<ext>`, returns the saved filenames in `files`, merges `meta.json` (`media` and `originalMessages`) across batches for the same peer, and refuses with HTTP 409 `MEDIA_FILE_CONFLICT` when a target filename already holds different content, a non-regular entry, or incompatible/cross-peer metadata (or `MEDIA_DIR_LOCKED` if another download holds the directory lock). Check the archive's own completion result independently of the RPC's success.

## Writes and uncertain outcomes

Contract metadata distinguishes external effects from reads and local file operations. The service checks the connection before an account effect. The test runner checks before preparation and again after asynchronous peer resolution. A cached peer cannot establish that the connection is still available.

The [effect adapter](../../packages/core/src/telegram/effect.ts) executes a single account callback or scoped send, callback or media send with no RPC retries. It also recognizes the SDK's exact refusal before request resolution, queueing and dispatch. A generic timeout or disconnect cannot establish that a request was never sent.

| Account code | Meaning and next step |
| --- | --- |
| `TELEGRAM_UNAVAILABLE` · 503 | The transport refused the operation before dispatch. Check the connection. |
| `TELEGRAM_RETRY_AFTER` · 429 | Telegram refused the attempt with a measured wait. Respect `retryAfterMs`. |
| `REQUEST_REFUSED` · 400–404 | The service refused the request before Telegram saw it. The message says why. |
| `TELEGRAM_READ_REFUSED` · 400 | Telegram refused the read. `details.reason` names a known cause, such as `CHAT_ADMIN_REQUIRED`. |
| `TELEGRAM_WRITE_REFUSED` · 400 | Telegram refused the write. Check `details.reason`, the request and permissions. |
| `TELEGRAM_WRITE_OUTCOME_UNKNOWN` · 409 | The write may have succeeded. Inspect the destination before deciding whether to repeat it. |
| `COPY_INTERRUPTED` · 409 | A batch failed. Compare the confirmed count and failed batch IDs with the destination. |
| `MEDIA_FILE_CONFLICT` · 409 | A target media filename or `meta.json` already exists with different content, non-regular type, or another peer's metadata. Existing files stay untouched. |
| `MEDIA_DIR_LOCKED` · 409 | Another media download currently holds the exclusive lock on the target directory. |

The [MTProto classifier](../../packages/core/src/telegram/failure.ts) uses StitchKit's failure vocabulary. Explicit RPC codes 400, 401, 403 and 404 indicate permanent refusal except for `BOT_RESPONSE_TIMEOUT`, which is ambiguous even with RPC 400.

The SDK owns wire recovery. The operation runner invokes no bot broadcast worker and never automatically repeats a write.

Scoped actions record their own outcomes, including a preparation refusal or an unknown result after possible dispatch. [Button callbacks](message-buttons.md) return a provider answer. A subsequent read establishes whether the menu changed. Requests receive stable error codes, and the service log has the causes.

The log tells about the service: starts, connection loss and return, waits that Telegram asks for, an ended session and each failed operation with its name, account, duration and code. A cause is written as [classes and codes](../../packages/core/src/core/safe-cause.ts), for example `HttpError 404 PEER_NOT_FOUND < RPCError 400 USERNAME_INVALID`. An error without a code gets the file and line where it began. Error texts, chats, messages and paths are never written, also when the Telegram library reports them. Successful calls are only in the [activity journal](activity-journal.md). `LOG_LEVEL` is `debug`, `info` (the default), `warn` or `error`. On macOS the service keeps its log file at mode `0600` and shortens it to the last megabyte when it passes 5 MB. On Linux the log is in the system journal.

### Timeouts and cancellation

The selected CLI profile supplies the RPC deadline. Use `--timeoutMs` for longer operations. The remote adapter preserves an explicit retryability decision and otherwise uses the status default. A timeout without server advice is non-retryable. The HTTP retry limit is zero, even for a retryable response.

CLI SIGINT and SIGTERM and MCP cancellation propagate to cooperative operations. A CLI caller abort yields `REQUEST_ABORTED` and exit 130. An expired deadline yields `REQUEST_TIMEOUT`. Neither guarantees cancellation of a non-interruptible SDK operation. Locks and permits are released when the underlying work ends.

## Verification

Run the checks from the repository root. They use local fixtures without a Telegram account.

```sh
bun run check
bun run test
bun run --cwd packages/core check:install
bun run --cwd packages/core check:transports
```

The install check runs the same HTTP, CLI and MCP tests in two fresh installations from the frozen lockfile. The development install includes DevKit. The production install excludes it. Both resolve the runtime dependencies without an AI SDK. The transport tests cover shared results and errors, invalid requests, authorization, SDK dispatch and recipient restrictions without publishing to Telegram.

For an authorized live check, use the [installed CLI](../guide/service.md#install), a running instance, a readable channel with at least two messages and an existing local archive. Set `REPORT_FILE` to a private absolute output path outside the checkout.

The probe uses one profile for HTTP, CLI and MCP. The profile must point to the service origin and contain a nonempty operator token. The example uses the `local` profile.

```sh
stitchgram verifyArchive --profile local --dir "$ARCHIVE_DIR" --json
bun run --cwd packages/core check:foundation -- "$PEER" "$ARCHIVE_DIR" "$REPORT_FILE" local
```

The [live probe](../../packages/core/scripts/check-foundation.ts) checks readiness, catalog coverage, authentication, history access, event configuration, CLI and MCP. It compares sizes and SHA-256 digests of originals before and after the checks.

The probe writes a report without sampled message text and does not start collection or transcription. A passing probe can still describe an incomplete archive.
