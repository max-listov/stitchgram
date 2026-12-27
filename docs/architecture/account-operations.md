# Account operations

The [account contract](../../packages/shared/src/contract.ts) defines 55 operations. Each one is an HTTP route, an MCP tool, a CLI command and an SDK method with the same name, input and result. `stitchgram <operation> --help` prints the fields.

| Task | Operations |
| --- | --- |
| Find a person or a chat | `getMe`, `getChat`, `findChats`, `iterDialogs`, `unreadDialogs`, `listContacts`, `listMembers`, `listTopics` |
| Read messages | `iterMessages`, `saveHistory`, `getMessages`, `searchGlobal`, `waitForMessage`, `getButtons`, `listScheduled` |
| Write | `sendMessage`, `sendMessages`, `sendFile`, `sendAlbum`, `sendPoll`, `saveDraft`, `editMessage`, `forwardMessages`, `copyChannel` |
| Act on a message | `react`, `pinMessage`, `markRead`, `clickButton`, `deleteMessages`, `deleteScheduled` |
| Manage chats | `createChat`, `updateChat`, `setChatPhoto`, `updateDialog`, `joinChat`, `leaveChat`, `setMember`, `createInviteLink` |
| Work with files and archives | `downloadMedia`, `transcribeMessages`, `downloadProfilePhoto`, `savePost`, `sendFolder`, `editFolder`, `syncMeta`, `scrapeChannel`, `archiveChannel`, `refreshArchive`, `archiveComments`, `verifyArchive`, `transcribeArchive` |
| Receive events | `eventsStatus`, `eventsFlush` |
| Anything else | `readApi`, `callApi` |

A chat is a username or a numeric ID that the account can see. Lists of people contain no phone numbers.

## When a call is refused

These refusals have a fixed text. They never repeat the chat, the message or the path from the call.

| Code | Meaning |
| --- | --- |
| `PEER_INVALID` · 400 | The chat is empty or is neither a numeric ID nor a username. |
| `PEER_NOT_FOUND` · 404 | The account cannot find the chat. A numeric ID works only for a chat that the account has already seen. |
| `MESSAGE_NOT_FOUND` · 404 | The chat has no such message. |
| `RECIPIENT_NOT_ALLOWED` · 403 | The person is not in the [list of people](stitchkit-foundation.md#destination-policy) who can get messages without one-time approval. |
| `APPROVAL_REQUIRED` · 403 | The write or 1..50 message batch (`sendMessages`, or `sendMessage` to a personal contact outside the allowlist) waits for one-time owner approval. Wait for the result with `approval_key` and the returned `approvalId`. |
| `BUTTON_NOT_FOUND` · 404, `BUTTON_CHANGED` · 409, `BUTTON_AMBIGUOUS` · 409 | [Read the buttons](message-buttons.md) again and choose one. |
| `BUTTON_SELECTOR_INVALID` · 400, `BUTTON_NOT_SUPPORTED` · 400 | The call names no button, more than one, or a type that cannot be pressed. |
| `PATH_NOT_ABSOLUTE` · 400, `PATH_NOT_ALLOWED` · 400 | Use an absolute path outside the folder with the service configuration. |
| `FILE_NOT_FOUND` · 404 | The file does not exist on the computer that runs the service. |
| `FILE_EXISTS` · 409 | The file is already there. `saveHistory` never replaces a file. |
| `TRANSCRIBE_NOT_FOUND` · 409 | The computer that runs the service has no [`transcribe` command](channel-archive.md#local-transcription). |
| `METADATA_NOT_FOUND` · 404 | The folder has no `meta.json`. |
| `METADATA_MEDIA_INVALID` · 400, `METADATA_MEDIA_NOT_FOUND` · 404 | `meta.json` names a file outside its folder, or one that does not exist. |
| `CHANNEL_MISSING`, `MESSAGE_ID_MISSING`, `CAPTION_TOO_LONG` · 400 | Correct the call or `meta.json`. |
| `ARCHIVE_NOT_FOUND` · 404 | The folder has no archive. |

A lookup without a connection returns `TELEGRAM_UNAVAILABLE`, and one that Telegram limits returns `TELEGRAM_RETRY_AFTER`. Neither says that the chat does not exist.

Files that the service creates, including downloads and archives, are readable only by the user who runs it.

## Find a chat

`findChats` looks through the chats of the account first, the archived ones included, and then asks Telegram for public ones. The chats of the account always come first.

```sh
stitchgram findChats --profile local --query "harbour" --table id,title,known,exact
```

A name matches in the other alphabet too, so `харбор` finds `Harbor`. Words of 4 to 7 letters can have one mistake, longer ones two. Then `exact` is `false`: the name is only similar, so make sure that it is the right chat before you write there. `known` says that the account already has the chat or the contact.

The service reads the whole list of chats once in ten minutes and keeps it in memory. A search in between asks only for the most recent chats, so several searches in a row do not make Telegram slow the account down. A new chat is found at once. A chat without news that changed its name, or that the account left, can keep the old entry for that time.

## Read a history

`iterMessages` returns one page of at most 100 messages, oldest first. Combine `search`, `from`, `kind`, `since`, `until` and `topicId` as needed. Write a time with its offset, such as `2026-05-31T09:00:00+02:00`. `commentsOf` reads the comments under one channel post. It works with the dates, `offsetId` and `afterId` and with no other filter. The comments are messages of the discussion group, so their IDs mean nothing in the channel.

- To go back in time, pass the returned `nextOffsetId` as `offsetId`. It is `null` when nothing is left, also when `since` ended the history.
- To read what is new, pass the last known ID as `afterId`. The next one is in `nextAfterId`, also when nothing is new.

## Save a whole period

`saveHistory` reads all pages of a period itself and writes them to one new JSON file on the service host.

```sh
stitchgram saveHistory --profile local --channel "$PEER" --since "2026-05-01T00:00:00+02:00" --until "2026-06-01T00:00:00+02:00" --file "$DATA_DIR/may.json" --json
```

The answer has the number of messages, the `first` and the `last` one with their dates, and `complete`. The file has the same summary and then `messages`, oldest first, one on each line, in the form [described below](#what-a-message-says). Without `until`, the period ends now.

`complete` is `true` only when the service has reached the first moment of the period or an empty page before it. One call saves about 20,000 messages. For a longer period, `complete` is `false`: call again with the returned `nextOffsetId` as `offsetId` and another file. A call that is refused or stopped leaves no file, so a part is never taken for the whole.

## Read voice messages

`transcribeMessages` turns up to 100 voice, audio and video messages into text. It needs the same [`transcribe` command](channel-archive.md#local-transcription) as an archive, and the recordings stay on the service host.

```sh
stitchgram transcribeMessages --profile local --channel "$PEER" --messageIds:='[1204,1210]' --json
```

Each message has its own result. `failed` counts those without a text, and the others still have theirs.

| `error` | Meaning |
| --- | --- |
| `MESSAGE_NOT_FOUND` | The chat has no such message. |
| `NO_SOUND` | The message has no recording. |
| `MEDIA_UNAVAILABLE` | Telegram did not give the whole file. |
| `TRANSCRIPTION_EMPTY` | The command heard no words. |
| `TRANSCRIPTION_FAILED` | The command ended with an error. The service log has its code. |

The files load four at a time and are transcribed one after another. They are deleted when the call ends. The command can keep a cache of its own.

## What a message says

Every operation that returns messages describes them in the same way.

| Field | Content |
| --- | --- |
| `author` | ID, name, username and kind of the sender. A channel post and an anonymous administrator have the chat itself here, with the name under the post in `signature`. |
| `topic` | ID and title of the forum topic, or `null` outside a forum. Pass its `id` as `topicId`. |
| `replyTo` | ID and author of the message that this one answers. `chatId` is set when that message is in another chat. |
| `forwardedFrom` | Who wrote a forwarded message first. A hidden account has only a name. |
| `action` | What happened, for a service message such as `chatAddUser`. Its `text` is empty. |

An empty `name`, `title` or `replyTo.author` means that Telegram did not send it or that the message is gone. The service does not guess. `searchGlobal` adds the `chat` of each message and does not look up topic titles or answered messages in other chats.

A page takes at most two more requests to Telegram, one for the topics and one for the answered messages outside the page. When Telegram refuses one of them, the page still arrives.

Telegram's own object is long, so it comes only with `raw: true`. An [archive](channel-archive.md) always keeps it.

## Say why

Every account operation accepts `purpose`: one phrase of at most 160 characters that tells the owner why the call is made. It appears in the [activity journal](activity-journal.md) and next to a write that waits for approval. It never reaches Telegram.

```sh
stitchgram iterMessages --profile local --channel "$PEER" --limit 50 --purpose "Collect the questions of this week"
```

## Send

`sendMessage`, `sendFile` and `sendAlbum` accept `replyTo`, `topicId`, `silent` and `scheduleAt`. A text message also accepts `commentOn`, which answers a channel post in its discussion group. The result then has the `chatId` of that group. Use it as `channel` to edit or delete the comment, because the same ID in the channel is another message. A file can go out as a voice message or a round video with `as`.

```sh
stitchgram sendMessage --profile local --channel "$PEER" --message "Published" --replyTo 1204 --silent true
stitchgram sendMessage --profile local --channel "$PEER" --message "Good morning" --scheduleAt "2030-01-01T09:00:00Z"
```

A scheduled message comes back with `scheduledFor`. Its ID belongs to Telegram's separate list of scheduled messages. Use it only with `listScheduled` and `deleteScheduled`.

A write that names a message acts only on messages of the named chat, also in `replyTo` and `topicId`. If one ID belongs to another chat, the whole call is refused. This matters in private chats and small groups, where Telegram counts messages across the whole account.

## Wait for an answer

`waitForMessage` returns when a new incoming message arrives in one chat, or `null` after `timeoutSeconds`. The default is 25 seconds and the limit is 60. Filter with `from` and `contains`.

```sh
stitchgram waitForMessage --profile local --channel "$PEER" --afterId 1204 --timeoutSeconds 60
```

An answer can arrive between your message and the wait. Pass the ID of your message as `afterId` to include it. The wait checks up to 1,000 later messages and returns the first match, so the next wait continues from its ID. Up to 16 waits run at once. They take no slots from the other operations, and a service stop ends them immediately. The clients allow 75 seconds for this call, whatever their usual timeout is.

## Who can be reached

A [key for chosen chats](chat-keys.md) can use 22 of these operations and only in its own chats.

The [destination policy](stitchkit-foundation.md#destination-policy) covers every way to reach a person: a message or its edit, a file, a poll, a reaction, a pin, a button, a forward or an invitation to a group. Three things are not checked: a draft, which only the account owner sees, a reading mark and a deletion.

Operations that remove something, move content or change another person's rights need `confirm: true`: `deleteMessages`, `deleteScheduled`, `forwardMessages`, `copyChannel`, `leaveChat`, `setMember`, `createInviteLink` and `callApi`.

## Call any other method

`readApi` and `callApi` call a method of the [Telegram API](https://core.telegram.org/methods) by its name. `readApi` accepts methods that change nothing. `callApi` accepts methods that change something and needs `confirm: true`.

```sh
stitchgram readApi --profile local --method messages.getDialogFilters --json
stitchgram callApi --profile local --method channels.toggleSlowMode --params '{"channel": "@example", "seconds": 30}' --confirm true
```

- Use the names from Telegram's documentation, such as `messages.getHistory` and `offset_id`. A wrong field name is refused with the list of accepted ones.
- Write a person or a chat as a username or a numeric ID, a long number as a string and bytes as base64. A nested object names its type in `_`.
- A ready-made `InputPeer` is refused. The service resolves each name itself and sends the resolved peer. The destination policy applies to the methods that speak to a person or in a chat. It does not apply to the methods that change only your own view or manage a group, such as a notification setting or a ban.
- Only the methods in the [approved lists](../../packages/core/src/telegram/api-methods.ts) work. Sign-in, passwords, sessions, payments, calls, secret chats, bot tokens, phone lookups and the deletion of whole chats are closed. So is every method that a library update adds.
- Phone numbers, invite links, access hashes and file references are removed from results.

A method that is in neither list is closed. A test holds the number of the Telegram layer and of its methods. It fails when a library update changes them, so a person reads the new methods before one opens.
