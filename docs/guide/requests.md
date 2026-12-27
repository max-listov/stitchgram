---
title: First requests
description: Read and search a chat, check a destination before writing, save files and choose an interface.
status: active
created: 2026-12-22 17:11 +04:00
updated: 2026-12-26 17:35 +04:00
type: guide
---

# First requests

Start with the [chat that you need](../architecture/account-operations.md#find-a-chat). The chats of the account come first, also when the name is typed in the other alphabet or with a mistake.

```sh
stitchgram findChats --profile local --query "harbour" --table id,title,known,exact
```

Set `PEER` to its ID or username. Use an operator profile for these reads. Choose a field projection to avoid printing full message text.

```sh
stitchgram iterMessages --help
stitchgram iterMessages --profile local --channel "$PEER" --limit 20 --table id,hasMedia
stitchgram iterMessages --profile local --channel "$PEER" --limit 20 --count-by hasMedia
```

Each message names its [author, topic and the message that it answers](../architecture/account-operations.md#what-a-message-says).

To search a conversation, set `QUERY` to the text to find. JSON output includes full messages. For the next older page, pass the returned `nextOffsetId` as `--offsetId` until it is `null`.

```sh
stitchgram iterMessages --profile local --channel "$PEER" --search "$QUERY" --limit 20 --json
```

To read a whole period in one call, use [`saveHistory`](../architecture/account-operations.md#save-a-whole-period).

`unreadDialogs` defaults to personal chats. Pass `--personalOnly false` to include groups and channels. The `kind` field distinguishes `private`, `group` and `channel`. The separate `markRead` command changes the account's read state.

Without `--profile`, the CLI takes the default profile, then the one named `local`, then the only one. An agent must name the profile of an operator key, because that key opens the whole account.

## Before writing

StitchGram acts as the signed-in user. Check the destination and content before approving a write. The operator key grants wide access, including operations that read files on the service host.

- By default, the recipient guard allows Saved Messages and denies other direct recipients. Put allowed numeric user IDs in `replyAllowlist` in a private root `watch.json`, or add people in the [macOS app](../architecture/mac-app.md#manage-access). The guard checks the resolved identity even when the caller supplies a username.
- Deleting, forwarding and copying a channel require explicit confirmation. A button callback can also trigger a real action.
- If a write times out or returns an unknown outcome, inspect the destination before trying again. Cancelling the caller cannot undo a request already accepted by Telegram.

## Files and archives

Pass file paths on the **service host**. Paths must be absolute and outside the checkout. Applications own the archives, media, transcripts and publication folders. Set `ARCHIVE_DIR` to a private directory for one channel snapshot.

```sh
stitchgram archiveChannel --profile local --channel "$PEER" --dir "$ARCHIVE_DIR" --limit 30 --json
stitchgram refreshArchive --profile local --dir "$ARCHIVE_DIR" --json
stitchgram verifyArchive --profile local --dir "$ARCHIVE_DIR" --json
```

A successful sample can still report `complete: false`. Reuse the directory to resume. `refreshArchive` keeps earlier versions of edited messages, marks deleted ones and adds new ones. Allow enough time for the synchronous request with `--timeoutMs`. [The archive guide](../architecture/channel-archive.md) describes full snapshots, comments, optional local transcription and verification.

## Client interfaces

- **TypeScript** — Use [`@stitchgram/sdk`](../architecture/sdk.md) to call the service. An operator has `account`, `keys`, `testAdmin` and `activity`. A chat key has `account` for its chats and `key`. A bot test runner has only `test`.
- **HTTP** — Send a Bearer token or `X-Api-Token`. Authenticated `GET /` returns readiness, connection state and an account operation catalog. Account operations take JSON at `POST /<operation>`.
- **MCP** — Connect to `/mcp` on the same listener with a credential appropriate to the tools you need. The service enforces scopes on every invocation.
- **Library** — The [workspace entry point](../../packages/core/src/index.ts) exports the archive engine, record schemas and source adapter. Importing it opens no connection and reads no account credentials.

Incoming delivery is off by default. The [event guide](../architecture/durable-events.md) explains how to configure a private receiver and acknowledge messages safely. A recipient allowlist does not enable event collection.
