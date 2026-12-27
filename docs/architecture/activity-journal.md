---
title: Activity journal
description: What the service records about each call, how it names the caller, and how to read the record.
status: active
created: 2026-12-22 12:05 +04:00
updated: 2026-12-26 16:18 +04:00
type: architecture
---

# Activity journal

The service records who called it, when, from where, what the call did and how it ended. The journal belongs to the service. It works the same on macOS and Linux, with or without the [macOS app](mac-app.md).

```sh
stitchgram list_activity --profile local --limit 20
stitchgram list_activity --profile local --changesOnly --search "release-notes"
stitchgram list_activity --profile local --problemsOnly --json
stitchgram list_activity --profile local --chat "$PEER"
stitchgram list_activity --profile local --conversation "$CONVERSATION"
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
| `purpose` | What the caller said about this step, or null |
| `caller`, `origin` | The best available name and place. The sources are kept in `client`, `process`, `mcpClient`, `grant`, `key` and `address`. |
| `outcome`, `code` | `running`, `succeeded`, `refused`, `failed` or `unknown`, with the stable error code |

`target` holds only a numeric ID, a username, `me` or the ID of a key or grant. A public `t.me` link becomes the username in it. Anything else, such as an invite link, a phone number or a text, is stored as `(other)`. `createChat` has no target yet, so its entry has the title that the caller chose. [One rule](../../packages/core/src/activity/names.ts) decides this for every service, also for a refused call.

Message text, captions, search queries, file paths, credentials and process arguments are never stored. `purpose` is the caller's own phrase of at most 160 characters and is stored as written. Reading the journal is not recorded, and neither is the wait for a decision: a caller repeats that call until the owner answers. A write that waits for the owner is `refused` with `APPROVAL_REQUIRED` and is not counted as a problem. The approved write has its own entry.

The service writes the entry before the call starts. If it cannot write, the call does not start. A write that Telegram did not confirm stays `unknown`. After a crash, the next start marks unfinished effects with `PROCESS_INTERRUPTED` and does not repeat them.

## How a caller gets its name

The first available source gives the name.

1. **A limited key.** It proves which [chat key](chat-keys.md) or [bot grant](scoped-testing.md) made the call.
2. **The caller's own description.** The CLI, SDK and app send `X-StitchGram-Client`. It holds the program, computer, user, folder, agent runtime, session and conversation.
3. **The process.** For a local HTTP client without that header, the service finds the process that holds the connection and reads its name and folder. The response waits for this for at most 300 ms.
4. **The MCP client name** from the protocol handshake.

Only a limited key is proof. Any holder of the operator key can send any description, so the journal explains activity and does not authenticate it. The header never changes what a call may do.

The CLI reads a fixed list of environment variables to detect the agent and session. The list is in [origin.ts](../../packages/core/src/cli/origin.ts). `session` is a name that a session manager can choose. `conversation` is the ID that the runtime gave to the conversation, so all calls of one agent stay together. An SDK application sets its name with the [`client` option](sdk.md#choose-a-client).

A process owned by another user, or one that closes its connection at once, can stay unidentified. The entry then says so.

## Storage and access

The journal is `~/.local/share/stitchgram/activity.sqlite` with mode `0600`. It keeps the newest 50,000 changes and the newest 20,000 reads and anonymous refusals. A flood of refused requests cannot remove the record of changes.

All journal operations require the operator key. A chat key and a bot grant cannot read them. `access_activity` lists the people who can receive direct messages, the chat keys and grants with their limits and last use, the writes that wait for the owner, and the callers of the last 30 days, each with the agent runtime that it named in its last call.

`POST /activity/photo` returns the small profile photo of the account, a person, a bot or a chat. The service reads at most four photos at once and keeps them in memory for a day. It accepts IDs and the usernames of chats in the account's list. For any other username it returns no photo, because a lookup would cost a Telegram request. Photo reads are not recorded.

`POST /activity/peers` finds a person, a bot or a chat in the account's list by name, username or ID. With `lookUp: true` it also asks Telegram for an exact username that the list does not have. These reads are not recorded either.

`GET /activityLive/watch` keeps a client up to date. The [live contract](../../packages/shared/src/activity-live.ts) is a StitchKit live feed: it sends the overview, the newest calls and the newest changes at once and again after each change. A slow reader gets the last state and not every one between. The feed is not part of the SDK.

## Steps for a program that shows the conversation

A program such as StitchMux shows what an agent says and does. The service tells it what the agent did in Telegram, so a step can have the chat, the purpose and the result and not only a command.

The service answers on the Unix socket `~/.local/state/stitchgram/owner.sock`. There is no key: only the user who runs the service can open the file. The [requests](../../packages/core/src/programs/contract.ts) are the ones that StitchMux sends to every program.

| Request | Answer |
| --- | --- |
| `GET /activity/follow?conversation=<id>` | The newest calls of one conversation and its writes that wait for the owner, again after each change |
| `GET /activity/waiting` | The conversations that have a write waiting for the owner, each with its request, again after each change |
| `POST /activity/list` | Older calls of the conversation |
| `POST /activity/picture` | The photo of a chat by its digest |
| `POST /activity/show` | Opens the chat of a call in Telegram on this Mac |
| `POST /access/ask/show` | Opens the waiting write in the app |
| `POST /access/ask/decide` | Takes Allow or Deny. Allow waits for the owner |

A call has its operation, chat, purpose and result, and never the text of a message. A waiting write has everything that the owner decides on: the text, the messages that it touches and every other field. No account operation is open here.

**Allow needs the owner.** An agent of the same user can send `/access/ask/decide` too, so Allow alone allows nothing. The service keeps the call open and asks the installed [app](mac-app.md#manage-access), which it opens without a window when it is closed. The app asks for Touch ID or the Mac password and names the chat and the text there. After a yes the service makes the decision itself, one time. While the owner is asked, the write has `deciding: true` in the feed.

| What happens | What becomes of the write | Answer |
| --- | --- | --- |
| The owner confirms | It is allowed, and the service sends it | `asked: true`, before the end of the sending |
| The owner turns away, or two minutes pass | It waits as before | `asked: true` |
| The caller closes the connection | The question closes, and the write waits | None |
| The write is decided or withdrawn elsewhere | The question closes | `asked: true` |
| A second Allow comes while the owner is asked | Nothing changes, and no second question opens | `asked: true` at once |
| The app is not installed or does not answer | It waits | `asked: false` |

An Allow can take two minutes and the start of the app, so the limit of the caller must be longer. **Deny** needs no confirmation and no app: the service makes it at once, and an open question for the same write closes. The record of the decision names the program that brought it. A write that is decided leaves `asks`. `decidable: false` means that this computer has no app that can ask.

The app hears the question at `GET /ownerAsks/asks` on the same socket and answers at `POST /ownerAsks/answer`. The service checks the place and the signature of the process at the other end, so [no other program](../../packages/core/src/access/owner-asks.ts) hears a question or answers one.

**The call that asked keeps the decision.** Its entry has `approval` with `state` and, once it is decided, the time in `at`. The ID of the entry stays the same.

| `state` | Meaning | `outcome` and `code` |
| --- | --- | --- |
| `waiting` | The owner has not decided | The refusal of the first call |
| `allowed` | The owner allowed it, in the app or from another program | How the write ended, or `running` |
| `denied` | The owner denied it | `refused`, `OWNER_DENIED` |
| `expired` | The hour passed, or the key was revoked | `refused` with the reason |
| `withdrawn` | The agent took it back | `refused`, `WITHDRAWN` |

The journal of the owner shows the parts one by one: the call that was refused for now, the decision and the write. The decision stays in the journal after the request itself is deleted. A call that asked before the service had this field has no `approval`.

An installation and an update write `~/.config/stitchmux/programs/stitchgram.json`, with the name, the command, the socket and the icon. StitchMux can be installed before or after. If the file cannot be written, the installer tells the reason and goes on. The command answers [`status --brief --json`](../guide/service.md), so StitchMux can show the version and the profiles too. `uninstall` removes the file. A service that runs from a checkout has none. A separate service user on Linux has its own home folder, so other users get no steps.

`conversation` comes from the CLI, which reads it from the environment of the agent. A call through MCP or HTTP without that header belongs to no conversation.
