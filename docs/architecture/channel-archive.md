---
title: Channel archives
description: Capture a channel, bring the archive up to date with edits, deletions and new messages, and verify each original.
status: active
created: 2026-12-12 11:40 +04:00
updated: 2026-12-26 17:35 +04:00
type: architecture
---

# Channel archives

The [archive engine](../../packages/core/src/archive) saves the channel history visible to the service's Telegram user account. It keeps message objects, text and available original attachments. Archiving makes no requests to send messages, mark history read or increment view counts.

The CLI, HTTP and MCP use the same engine. The library entry point `@stitchgram/core` also exports the engine for callers that supply an `ArchiveSource`. Importing the library needs no account configuration. The service uses its existing MTProto client for history.

## Capture a snapshot

Set `PEER` to a channel ID or username the account can access. Set `ARCHIVE_DIR` to a private, absolute directory on the **server**. The API rejects relative paths and paths inside the checkout, including symlinks resolving into it.

1. Start with a sample. A positive limit counts messages. If the boundary falls inside an album, the engine includes the remaining messages in that album.

   ```sh
   stitchgram archiveChannel --profile local --channel "$PEER" --dir "$ARCHIVE_DIR" --limit 30 --json
   ```

2. Verify the files. Read the `complete` flag and error list even when the command exits successfully.

   ```sh
   stitchgram verifyArchive --profile local --dir "$ARCHIVE_DIR" --json
   ```

3. To continue through all accessible history, reuse the directory with `--limit 0`. Set `TIMEOUT_MS` to a positive millisecond budget sufficient for this synchronous operation.

   ```sh
   stitchgram archiveChannel --profile local --channel "$PEER" --dir "$ARCHIVE_DIR" \
     --limit 0 --timeoutMs "$TIMEOUT_MS" --json
   ```

Reusing the directory resumes the same snapshot. The first observed head fixes its upper boundary. To include later publications, [refresh the archive](#keep-up-with-the-channel). A checkpoint from another channel is rejected.

## Keep up with the channel

`refreshArchive` compares every saved message with the channel and then adds newer ones.

```sh
stitchgram refreshArchive --profile local --dir "$ARCHIVE_DIR" --timeoutMs "$TIMEOUT_MS" --json
```

| In Telegram | In the archive |
| --- | --- |
| The text, formatting or attachment changed | The record holds the current message. The earlier one moves to `observations/` with its attachment |
| The message is gone | The record and its files stay. `deletedObservedAt` holds the time when the refresh noticed it |
| Only views, reactions or replies grew | Nothing changes. The counters keep the values from the saved observation |
| Telegram made or changed the preview of a link by itself | It is not an edit. A preview that was missing is downloaded, a saved one stays |
| A newer message appeared | It is added with its attachment |

A message counts as deleted only when Telegram answers with an empty message for its ID. A failed read marks nothing. IDs that Telegram did not answer about are counted in `changes.unread`, and the operation ends as incomplete.

The refresh sees the state at the time of the pass. It cannot recover several edits made between two passes, or a message that appeared and disappeared between them. If a deleted message becomes readable again, the mark is removed.

Telegram finds a chat that the account has not joined only by its username. If the saved ID is not enough, the operation is refused. Repeat it with `--channel "$PEER"`. The archive accepts only its own chat. `archiveComments` takes the same option.

A private chat or a small group has no numbering of its own: each account counts its messages differently. `checkpoint.json` therefore holds the ID of the [account](several-accounts.md) that saved such a chat, and another account is refused. An archive without that ID is refused too. Save the chat again in a new folder. Channels and large groups number their messages themselves, so every account that can read them can continue.

An interrupted refresh leaves a consistent archive. Repeat the command to finish it. An archive that started at a nonzero `--offsetId` is compared, but gets no newer messages. Discussions are separate archives. `refreshArchive` does not follow them.

## Resume and recover

`--pageSize` accepts 1–100 messages and defaults to 100. An initial `--offsetId` excludes that ID and higher ones. It applies to a new selection only. A snapshot starting at a nonzero offset cannot qualify as a full archive.

The engine pages downward using the exclusive offset as its sole upper cursor. Combining it with a separate maximum ID can cause the SDK to request the same page repeatedly. Resume starts below the last committed ID. An empty page marks history exhaustion. Gaps in message numbering and the observed total alone cannot establish completeness.

Each message record and its attachment status are saved before the engine atomically advances `checkpoint.json`. One exclusive lock protects archive mutations. An unreadable lock owner does not justify discarding the lock.

On SIGINT or SIGTERM the CLI cancels its wait and signals the remote operation. The archive checks cancellation between steps. Allow an in-progress SDK operation to finish before resuming. A disconnected caller alone cannot prove that the server released the lock.

A resumed run verifies the size and SHA-256 digest of previously downloaded originals. Missing or damaged files are downloaded again. A `.part` file never counts as a download. The engine restarts the file from the beginning. Archive reads use bounded retries for provider flood delays and can refresh an expired file reference by fetching the message again.

## Files on disk

| Path | Contents |
| --- | --- |
| `checkpoint.json` | Channel identity, the account of a private chat, title, head ID, exclusive cursor, starting offset, observed history total, saved IDs, history exhaustion and the place of an unfinished addition of newer messages |
| `messages/<id>/message.json` | Serialized Telegram object, literal text, album ID, date, observation time, media descriptor and download state |
| `messages/<id>/original.<ext>` | Verified photo, video, animation, document, voice recording or audio file |
| `messages/<id>/observations/` | Earlier versions of an edited message with their attachments, and records of media that the library could not read at first |
| `messages.jsonl` | Saved records sorted by ascending message ID |
| `changes.jsonl` | One line per noticed edit or deletion, with the earlier and current text |
| `posts.md` | Albums, text, dates, observed views, noticed changes and links to media, discussions and transcripts |
| `manifest.json` | Verification report at export time with file status, byte counts and SHA-256 digests |
| `threads/<post-id>/` | An accessible comment thread in the same archive format |
| `comments.json` | Summary and status of requested discussions |
| `transcriptions/<id>/` | Transcript, words, timing, engine status and a receipt linking outputs to the original |
| `transcriptions.json` | Transcription outcomes by message ID |

The `raw` object preserves the observed entities, edits, replies, views, forwards, reactions and other serialized fields. The Markdown view is a reading aid. Counts reflect the observation time. Edits and deletions that happened before the first collection cannot be reconstructed.

### Choose the original

Media metadata includes identifiers, MIME information, attributes and expected size when available. Unlike the scoped test endpoint, the archive engine has no small inline payload limit. It writes files directly to the chosen directory.

For a photo, the [size selector](../../packages/core/src/archive/photo.ts) chooses the largest available pixel area. A full-resolution progressive image can be smaller in bytes than an intermediate thumbnail. The same choice drives the expected byte count and the photo type passed to the SDK's file download.

For a web preview containing both a document and a photo, the document takes precedence in metadata and download. This prevents a preview image from standing in for a video or file. Downloads must be nonempty and match the expected byte count when known.

The service can refresh a saved `MessageMediaUnsupported` record on resume. If the SDK recognizes the attachment, the engine preserves the earlier record with its observation time and writes a new observation. A paid preview without its original remains unavailable.

## Discussions

Run the discussion pass separately.

```sh
stitchgram archiveComments --profile local --dir "$ARCHIVE_DIR" --json
```

The pass considers saved messages with a positive `raw.replies.replies` count. The account's access determines which discussions it can read. A refusal appears as an error in `comments.json`. An empty list means there were no candidates in this selection. It says nothing about other discussions on the channel.

## Local transcription

Transcription is optional. The service host needs a `transcribe` executable on its path. Run this pass only for content you have permission to process. For single messages without an archive, use [`transcribeMessages`](account-operations.md#read-voice-messages).

```sh
stitchgram transcribeArchive --profile local --dir "$ARCHIVE_DIR" --json
```

The pass handles saved voice and audio messages. Add `--videoIds:='[101,102]'` to include specific video messages, replacing the sample IDs. Each source must have a verified original. The adapter sends a temporary copy named by the original SHA-256 digest to the local executable and leaves the original intact.

The executable receives that file as its argument. Its final stdout line must name a result directory with the following files.

| File | Required output |
| --- | --- |
| `status.json` | A successful result with `status` set to `done`, an engine name and a null error |
| `transcript.txt` | Nonempty text |
| `words.json` | A nonempty array of words with string `word` and finite, nonnegative `start` and `end` times |

The archive saves the original word file byte for byte as `words.raw.json`. For reversed intervals it sets the corrected end equal to the start. The derived duration is zero. No alignment is inferred. The file `timing.json` records the affected indices, original and corrected boundaries, the policy `reverse-interval-zero-duration` and approximate quality.

The receipt binds the source hash to the transcript, normalized words, raw words and timing hashes. Resume verifies available hashes before reuse. A valid receipt without optional timing hashes remains usable. Automatic transcripts require human review for accuracy.

## What verification proves

`verifyArchive` checks saved records and original files. An absent archive is refused. A successful verification request can return an incomplete report with specific errors. Check four conditions for `complete: true`.

- The selection started at the channel head.
- The traversal reached an empty page of accessible history.
- No addition of newer messages is unfinished.
- Every detected attachment has a verified original, or its loss is counted in `lost`.

`deleted` counts saved messages that Telegram no longer has. `lost` counts attachments that were not saved before their message was deleted or got another attachment. This includes a saved file that was damaged by then. The damaged file stays in `observations/`. Lost attachments cannot be recovered and do not make the archive incomplete, so read this number together with `complete`.

A bounded sample can have no errors and still be incomplete. Compare `media` with `downloaded`. Only a verified download counts. The other asset states are pending, unavailable and error. Review every error and reconcile against the channel before relying on the inventory.

Archive collection, discussion and transcription failures can return `ARCHIVE_INCOMPLETE` with HTTP 422 and a nonzero CLI exit. Consult the records, receipts and service logs for details. Check the discussion and transcription summaries separately. Archive verification measures neither thread coverage nor speech recognition quality.

A caller monitoring progress can read checkpoint and message files and report measured counts. Keep any estimated completion time separate from those measurements.
