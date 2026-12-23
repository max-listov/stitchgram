---
title: Activity journal
description: What the service records about each call, how it names the caller, and how to read the record.
status: active
created: 2026-12-22 12:05 +04:00
updated: 2026-12-23 06:44 +04:00
type: architecture
---

# Activity journal

The service records who called it, when, from where, what the call did and how it ended. The journal belongs to the service. It works the same on macOS and Linux, with or without the [macOS app](mac-app.md).

```sh
stitchgram list_activity --profile local --limit 20
stitchgram list_activity --profile local --changesOnly --search "release-notes"
stitchgram list_activity --profile local --problemsOnly --json
stitchgram list_activity --profile local --chat "$PEER"
stitchgram overview_activity --profile local
stitchgram access_activity --profile local
```

At a terminal, `list_activity` prints one line per call in local time. A pipe or `--json` gets the complete records. `--caller` takes the exact name of a caller. `--chat` takes an ID or a username and also finds calls that used the other name of the same chat. Pass the returned `nextBefore` as `--before` for older entries. The SDK has the same reads under `activity`.

## What an entry contains

| Field | Content |
| --- | --- |
| `at`, `durationMs` | Start of the call and its measured length |
| `operation`, `action`, `kind` | The contract operation. `kind` is `read`, `local`, `effect` or `access`. |
| `action` of `callApi`, `readApi`, `setMember` | The Telegram method, or what happened to the member. The person and the arguments are not stored. |
| `account` | The [account](several-accounts.md) of the call, or null when the call named no existing one |
| `target`, `targetTitle`, `items` | The ID or username of the peer, its title when the service knows it, and the number of messages or files |
| `caller`, `origin` | The best available name and place. The sources are kept in `client`, `process`, `mcpClient`, `grant`, `key` and `address`. |
| `outcome`, `code` | `running`, `succeeded`, `refused`, `failed` or `unknown`, with the stable error code |

`target` holds only a numeric ID, a username, `me` or the ID of a key or grant. A public `t.me` link becomes the username in it. Anything else, such as an invite link, a phone number or a text, is stored as `(other)`. `createChat` has no target yet, so its entry has the title that the caller chose. [One rule](../../packages/core/src/activity/names.ts) decides this for every service, also for a refused call.

Message text, captions, search queries, file paths, credentials and process arguments are never stored. Reading the journal is not recorded. A write that waits for the owner is `refused` with `APPROVAL_REQUIRED` and is not counted as a problem. The approved write has its own entry.

The service writes the entry before the call starts. If it cannot write, the call does not start. A write that Telegram did not confirm stays `unknown`. After a crash, the next start marks unfinished effects with `PROCESS_INTERRUPTED` and does not repeat them.

## How a caller gets its name

The first available source gives the name.

1. **A limited key.** It proves which [chat key](chat-keys.md) or [bot grant](scoped-testing.md) made the call.
2. **The caller's own description.** The CLI, SDK and app send `X-StitchGram-Client`. It holds the program, computer, user, folder, agent runtime and session.
3. **The process.** For a local HTTP client without that header, the service finds the process that holds the connection and reads its name and folder. The response waits for this for at most 300 ms.
4. **The MCP client name** from the protocol handshake.

Only a limited key is proof. Any holder of the operator key can send any description, so the journal explains activity and does not authenticate it. The header never changes what a call may do.

The CLI reads a fixed list of environment variables to detect the agent and session. The list is in [origin.ts](../../packages/core/src/cli/origin.ts). An SDK application sets its name with the [`client` option](sdk.md#choose-a-client).

A process owned by another user, or one that closes its connection at once, can stay unidentified. The entry then says so.

## Storage and access

The journal is `~/.local/share/stitchgram/activity.sqlite` with mode `0600`. It keeps the newest 50,000 changes and the newest 20,000 reads and anonymous refusals. A flood of refused requests cannot remove the record of changes.

All journal operations require the operator key. A chat key and a bot grant cannot read them. `access_activity` lists the people who can receive direct messages, the chat keys and grants with their limits and last use, the writes that wait for the owner, and the callers of the last 30 days, each with the agent runtime that it named in its last call.

`POST /activity/photo` returns the small profile photo of the account, a person, a bot or a chat. The service reads at most four photos at once and keeps them in memory for a day. It accepts IDs and the usernames of chats in the account's list. For any other username it returns no photo, because a lookup would cost a Telegram request. Photo reads are not recorded.

`POST /activity/peers` finds a person, a bot or a chat in the account's list by name, username or ID. With `lookUp: true` it also asks Telegram for an exact username that the list does not have. These reads are not recorded either.

`GET /activityLive/watch` keeps a client up to date. The [live contract](../../packages/shared/src/activity-live.ts) is a StitchKit live feed: it sends the overview, the newest calls and the newest changes at once and again after each change. A slow reader gets the last state and not every one between. The feed is not part of the SDK.
