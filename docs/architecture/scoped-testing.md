---
title: Scoped Telegram bot tests
description: Give a runner revocable access to one verified bot and inspect the outcome of each action.
status: active
created: 2026-12-12 11:39 +04:00
updated: 2026-12-22 13:13 +04:00
type: architecture
---

# Scoped Telegram bot tests

A test grant lets a runner interact with one verified bot through the service's Telegram account. The session and operator credential stay with the owner. The **test token is a bearer credential**. Subject, project and task names record attribution. They do not authenticate the runner.

Use a test bot and check the cost and consequences of actions before issuing a grant. A write can trigger a bot workflow or a charge. A quota on calls cannot cap monetary cost.

## Set the scope

The owner uses the [account profile](../guide/service.md#profiles) to list, issue, change, revoke and audit grants. The runner has a separate profile with its own token. Every command uses the [same contracts](../../packages/shared/src/testing.ts) over CLI, HTTP and MCP.

| Owner choice | Default | Explicit alternatives |
| --- | --- | --- |
| `durationMinutes` | 30 minutes | 1–525,600 minutes (one year) or JSON null for no expiry |
| `maxReads` | 100 attempts | 1–1,000 or JSON null for no ceiling |
| `maxWrites` | 10 attempts | 1–100 or JSON null for no ceiling |
| `allowWrites` | Off | Permit sends, clicks and uploads |
| `allowMedia` | Off | Permit media reads and, with writes, uploads |
| `allowLinks` | Off | Permit navigation data on an allowed click |
| `includeHistory` | Off | Set the lower bound to zero for this bot only |
| `environment` | Unspecified | Label the bot as development or production |

Only the owner sets these options. The service never infers an environment from a username. Omitting a duration or quota applies its default. Passing `--durationMinutes:=null`, `--maxReads:=null` or `--maxWrites:=null` explicitly removes the corresponding bound. Counters and audit records remain active. A grant without expiry lasts until revoked.

### Issue and revoke

1. Inspect existing grants. Only one active grant can cover a given account and bot.

   ```sh
   stitchgram grants_test_admin --profile local --json
   ```

2. Verify the bot's numeric ID and username. Set `BOT_ID` and `BOT_USERNAME` to those values. For an unfamiliar peer, the service can resolve the supplied username and requires the numeric ID to match.
3. Issue a short read-only grant. Set `GRANT_FILE` to a **new** file path in a private directory outside the checkout. The result contains the token exactly once. Keep it out of shared logs and shell history.

   ```sh
   (
     umask 077
     set -C
     stitchgram issue_test_admin --profile local --peer "$BOT_ID" --botUsername "$BOT_USERNAME" \
       --subject runner --project example/shop --task smoke-test \
       --durationMinutes 15 --maxReads 10 --effectsAcknowledged true --json > "$GRANT_FILE"
   )
   ```

4. Give the runner only the scoped credential and service address through a secure channel. Store them in a private [CLI profile](../guide/service.md#profiles) named `bot-test`. Keep the grant ID for audit and revocation.
5. When testing ends, use the operator profile to revoke the grant by ID.

   ```sh
   stitchgram revoke_test_admin --profile local --id "$GRANT_ID" --json
   ```

Issuance requires `effectsAcknowledged: true`. The service checks the current user with `getMe`, verifies the bot flag and ID and records the newest message as the exclusive history boundary unless the owner includes prior history.

The [macOS app](mac-app.md#manage-access) does the same steps in its window.

### Change an active grant

`update_test_admin` changes the end, the limits and the permissions of a grant that still works. The token stays the same, so the runner continues without a new key.

```sh
stitchgram update_test_admin --profile local --id "$GRANT_ID" \
  --durationMinutes 10080 --maxWrites 200 --effectsAcknowledged true --json
```

An omitted field keeps its value. `durationMinutes` counts from now. `maxReads` and `maxWrites` are totals for the whole grant, including the attempts already made. The bot, holder, project and task never change. An expired or revoked grant cannot be changed. Issue a new one.

`access_activity` returns `lastUsedAt` for each grant, the time of its last action. Use it to find grants that nobody needs.

The audit record names the operator of each change. Repeated revocation preserves the first revocation time and operator. Revocation cannot cancel a request that Telegram has already accepted. Expired or revoked tokens fail authentication. The operator can inspect the grant for the reason.

## Run a test

1. Use the scoped profile to inspect this grant and the transport connection. The snapshot includes `state`, `connected` and `observedAt` and requires no Telegram RPC.

   ```sh
   stitchgram status_test --profile bot-test --json
   ```

2. Choose a fresh action key for a new logical action. Use 8–100 ASCII letters, digits, underscores or hyphens. A history request reads the most recent messages inside the grant's boundary.

   ```sh
   stitchgram run_test --profile bot-test --actionKey smoke-history-0001 \
     --action:='{"operation":"history","limit":5}' --json
   ```

3. Retrieve the receipt if the response was lost.

   ```sh
   stitchgram receipt_test --profile bot-test --actionKey smoke-history-0001 --json
   ```

A runner cannot select another bot or account. `test.receipt` returns the operation and available metadata, including outcome, error code, message ID, callback text and retry delay. A missing entry returns `receipt: null`. An active token can retrieve receipts even when the bot is busy, a quota is exhausted or Telegram is disconnected.

### Action types

| Operation | Input and behavior |
| --- | --- |
| `history` | Read up to 50 recent messages, default 20. The grant boundary can reduce the result. |
| `message` | Fetch one in-scope message by ID. |
| `send` | Send text to the granted bot. Requires writes. |
| `click` | Supply the current message ID, row, column and fingerprint. Requires writes, including for navigation. |
| `media` | Read a photo preview or explicitly request an original. Requires media access. |
| `upload` | Send bytes to the bot. Requires both media access and writes. |

Every message must belong to the granted peer and have an ID greater than `minMessageId`. The response exposes content fields without raw Telegram objects, file references or session state.

### Rich content and buttons

Rich Message `blocks` preserve document order, headings, paragraphs, captions, media, nesting and the open state of details. Image and video dimensions appear in pixels when available. Block text supplies a fallback if the top-level text is empty. Top-level `media` describes a regular attachment.

For embedded media, pass the fingerprint from the chosen block's media descriptor and its message ID. The service reads the message again and resolves that fingerprint against its current attachments. A replaced or missing reference yields `STALE_MEDIA`.

The [shared button reader](message-buttons.md) returns coordinates, text, kind, fingerprint and optional style and custom emoji ID. A click verifies the fresh fingerprint. It can execute a password-free callback or send the label of a default reply button. Disabled, payment, contact, location and password actions are refused.

With link access, eligible URL, WebView and login buttons can return `navigation.url` for the caller to inspect. Callback answers can also supply a link. Only HTTP(S) links without user information qualify. The server supplies no login session, web app credentials, second factor or payment approval.

### File limits

The default photo preview is JPEG up to 512,000 bytes. Set `original: true` for an original photo, video, audio file or document up to 7 MiB. The service checks the byte count against metadata. HTTP allows a 10 MiB JSON body for `/test/run` to accommodate base64. MCP hosts may impose separate limits or duplicate results in structured and text content.

Uploads take canonical base64, a file name without path components or control characters, a MIME type, a kind and an optional caption. The decoded file must fit within 7 MiB. The service accepts neither server paths nor download URLs.

| Kind | Additional metadata |
| --- | --- |
| `photo`, `document` | None required |
| `audio`, `voice` | Whole seconds of duration |
| `video`, `videoNote` | Duration in seconds, width and height |

The adapter transfers 512 KiB parts with caller cancellation, a ten-second RPC deadline per part and no automatic retries. Before the final send it checks the grant again. A stable random ID ties outgoing sends to the grant and action key. A successful send requires an outgoing message receipt.

## Interpret outcomes

The service reserves the quota and action fingerprint together in SQLite before calling Telegram. It never holds the transaction open across a network wait. A busy lock serializes actions for one account and peer. The runner checks the connection before preparation and checks cancellation, transport, expiry and revocation again before dispatch.

| Outcome | How to respond |
| --- | --- |
| `running` | Query the receipt again. A process interruption leaves an unknown result after restart. |
| `succeeded` | Use the returned receipt. For a callback, read the bot's response separately. |
| `refused` | Check the code. A known disconnect yields `TELEGRAM_UNAVAILABLE`. Other preparation failures can yield `TELEGRAM_PREPARATION_FAILED`. A flood wait carries the measured delay. |
| `unknown` | Inspect the bot before taking further action. Never issue the same effect under a new key to recover a lost response. |

An explicit permanent RPC refusal is conclusive. A bot response timeout, even with RPC code 400, can follow a successful effect. The effect adapter recognizes the SDK's specific pre-queue refusal. It never infers the absence of a write from a generic disconnect or timeout after dispatch.

## Replay, retention and audit

Reusing a key inside the same grant returns the stored result. Different input yields `ACTION_KEY_CONFLICT`. A client selecting a button by label can supply `pressIntent`, a SHA-256 digest of its logical selection. The service records that intent and the actual selected message ID before dispatch.

Matching intent on a repeated click returns the existing outcome even if a concurrent caller selected a changed button. Reconnection cannot turn a previous unknown outcome into a new action. A new grant has its own key space.

The [store](../../packages/core/src/testing/store.ts) keeps grants, security events and action records in `~/.local/share/stitchgram/testing.sqlite` with mode `0600`. It stores only a SHA-256 hash of the test token. Treat this file as sensitive. Retained read results can contain message content.

- Media bytes and navigation links go only to the current caller. A replay can report `PAYLOAD_NOT_RETAINED`. A new media read requires a fresh key.
- The store retains the last 200 completed read receipts per grant, for at most 30 days.
- A write receipt keeps its text for 30 days, and only the newest 1000 of a grant do. After that a replay reports `PAYLOAD_NOT_RETAINED`. The key itself stays while the grant works, so the same key never sends twice.
- Receipts of a grant that ended more than 30 days ago are removed, except its newest one, which shows the last use. A receipt with an unknown outcome is never removed.
- Removed text does not stay in the free pages or the log of the database. The service cleans up at its start, once a day and after every 200 actions.
- Grant issuance and revocation are separate security records. Operator audit exposes metadata without message content, tokens or media.

```sh
stitchgram audit_test_admin --profile local --id "$GRANT_ID" --json
```

The [test suite](../../packages/core/src/testing) covers HTTP and MCP authorization, restart with a file-backed database, quotas, duplicate actions, wrong peers, button restrictions, media handling and revocation during preparation.
