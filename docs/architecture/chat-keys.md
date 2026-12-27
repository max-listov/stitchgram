---
title: Keys for chosen chats
description: Give an agent or a program a few chats instead of the whole account, and approve what it writes.
status: active
created: 2026-12-22 16:46 +04:00
updated: 2026-12-27 13:01 +04:00
type: architecture
---

# Keys for chosen chats

A chat key opens only the chats that you name, for a limited time and a limited number of calls. For its holder, the other chats of the account do not exist. Writing has three settings: closed, open, or open after you approve each write.

Use it when an agent needs one work chat or a digest of three channels. To test a bot through its buttons and files, use a [bot grant](scoped-testing.md). The operator key opens everything, so keep it to yourself.

## Create a key

In the [macOS app](mac-app.md#manage-access), press the plus button next to **Access to chats**. In the CLI, prepare the input in a private file and write the result to a private file, because the key is shown only once.

```sh
(umask 077 && stitchgram issue_key --profile local --name "Support answers" \
  --chats '["@example_support", "-1001234567890"]' --writing ask \
  --durationMinutes 10080 --maxReads 1000 --maxWrites 100 --json > "$KEY_FILE")
stitchgram list_keys --profile local
stitchgram update_key --profile local --id "$KEY_ID" --writing deny
stitchgram revoke_key --profile local --id "$KEY_ID"
```

| Field | Meaning | Default |
| --- | --- | --- |
| `chats` | Up to 100 IDs or usernames. `null` opens every chat except Telegram's service chat, which has sign-in codes. | Required |
| `writing` | `deny`, `ask` or `allow` | `deny` |
| `durationMinutes` | Counted from now, up to a year. `null` lasts until revoked. | One day |
| `maxReads`, `maxWrites` | Totals for the whole life of the key. `null` has no limit. | 1,000 and 50 |

A change keeps the token. An omitted field keeps its value. A key belongs to the [account](several-accounts.md) that issued it, and this never changes. To change the chats of its key, name that account in the call.

## Use a key

The holder calls the same [account operations](account-operations.md) over HTTP, CLI, MCP or the [SDK](sdk.md#ask-before-writing). MCP lists only the tools that the key can use. `status_key` shows its chats, end and use.

| Group | Operations |
| --- | --- |
| Read | `getMe`, `getChat`, `iterDialogs`, `unreadDialogs`, `listMembers`, `listTopics`, `getMessages`, `iterMessages`, `waitForMessage`, `getButtons`, `listScheduled` |
| Write | `sendMessage`, `sendMessages`, `sendPoll`, `editMessage`, `deleteMessages`, `deleteScheduled`, `saveDraft`, `forwardMessages`, `react`, `pinMessage`, `markRead`, `clickButton` |

Everything else is closed: search across the account, contacts, chat management, files, archives, events and methods called by name. The [rules](../../packages/core/src/access/key-rules.ts) name every operation, and the compiler asks for a decision about each new one.

- Lists contain only the chats of the key. The filter works before the limit.
- A username is compared with the chats of the key. It never starts a search in Telegram, unless the key opens every chat.
- A message ID from another chat is refused, also in `replyTo` and `topicId`.
- The fields `from` and `commentsOf` of a history, `from` of a wait, `commentOn` of a message and `file` of an edit are closed, because they lead outside the chats or to files on the server.
- Results have no phone numbers, access hashes or file references. The text of a message stays as it was written, including any links or numbers in it.
- The [list of people who can receive direct messages](stitchkit-foundation.md#destination-policy) applies to a key as it does to everybody.

## Approve a write

Owner approval covers three cases through one queue and one Touch ID confirmation:

- A chat key with `writing: ask` requesting any write.
- Any caller (including an operator profile) calling `sendMessage` to a personal contact outside `replyAllowlist`.
- Any caller requesting a batch of 1 to 50 messages (`sendMessages`, with either a shared `message` across `channels` or per-recipient `items`), to any recipients on any connected account.

The call does not go to Telegram immediately. The caller gets `APPROVAL_REQUIRED` with one `approvalId`, and the request appears to you with the caller (agent, project, session), the account, the recipient(s) (marking new personal contacts outside the allowlist), the message text(s), every non-default field and any touched messages. A long previewed message is cut after 300 characters and ends with “…”.

1. The caller calls `approval_key` with the `approvalId` (works for both operator profiles and chat keys). It waits up to 60 seconds for the decision and can be called again.
2. You allow (with Touch ID on macOS) or deny the request once.
3. **The service sends the approved message or batch itself, one time, without adding recipients to `replyAllowlist`.** The caller must not repeat the call. The result (including per-recipient delivery statuses for `sendMessages`) comes from `approval_key`.

A caller that no longer wants the pending write takes it back with `withdraw_key` and the same ID. After your decision this is refused.

Before it sends, the service checks the key, its chats, its limits and the recipient list again. The write that goes out is the stored one. The holder cannot change it after you have read it. For a button you see its label. If the bot changes that button before your decision, the press is refused.

```sh
stitchgram approvals_key --profile local --json
stitchgram decide_key --profile local --id "$APPROVAL_ID" --allow true
```

| State | Meaning |
| --- | --- |
| `waiting`, `running` | No decision yet, or the service is sending |
| `succeeded` | Telegram accepted the write |
| `denied`, `expired` | You refused, or nobody decided in one hour. Nothing was sent. |
| `withdrawn` | The holder took it back. Nothing was sent. |
| `refused`, `failed` | The write was not made. `code` has the reason. |
| `unknown` | Telegram did not confirm. Check the chat. The service does not send again. |

A key can have 20 open requests. The content of a request is erased from the disk when it is denied, withdrawn, sent or an hour old. The result stays for one hour and the record without content for seven days. If the service stops while it sends, the request becomes `unknown`.

### Who can decide

Every agent on a computer can hold the operator key, so the key alone would let an agent approve itself.

- **On macOS**, `decide` works only from the installed app. The [service checks](../../packages/core/src/access/owner-app.ts) which process holds the connection and that the same developer signed the app and the service. The app asks for Touch ID or the Mac password before it allows a write, so a program that controls the screen cannot press Allow for you. Deny needs no confirmation. The CLI gets `OWNER_APP_REQUIRED`. A program such as StitchMux can bring a decision [on the socket of the service](activity-journal.md#steps-for-a-program-that-shows-the-conversation). The service then asks you through the app before it allows anything.
- **On Linux** there is no app, and the operator key decides. Do not give that key to an agent whose writes you want to approve.

`decide` is not an MCP tool on any system.

Someone who holds the operator key can also create a key with `writing: allow` or write without any key. Approval protects you from the holder of a chat key, not from the holder of the operator key.

## Refusals

| Code | Meaning |
| --- | --- |
| `KEY_CHAT_CLOSED` | The key does not open this chat. The answer is the same when the chat does not exist. |
| `KEY_OPERATION_CLOSED`, `KEY_FIELD_CLOSED` | Chat keys never have this operation or field |
| `KEY_READ_ONLY` | Writing is `deny` |
| `KEY_LIMIT_REACHED`, `KEY_EXPIRED`, `KEY_REVOKED` | The key has ended. The owner can raise a limit of an active key. |
| `APPROVALS_FULL` | 20 writes of this key already wait |
| `APPROVAL_CLOSED`, `APPROVAL_NOT_FOUND` | The request is decided, or it belongs to another key |

The [journal](activity-journal.md) records each call with the name of the key, also when it was refused. A chat key cannot read the journal, its live feed or the service state, and it cannot see or change keys.

## Storage

Keys and requests are in `~/.local/share/stitchgram/access.sqlite` with mode `0600`. The file has a hash of each token and never the token. While a write waits, its text is in this file too.
