---
title: StitchGram
description: Managed Telegram user sessions for account operations, limited keys, channel archives and bot tests.
status: active
created: 2026-12-12 11:37 +04:00
updated: 2026-12-22 16:46 +04:00
type: vision
---

# StitchGram

StitchGram lets applications work with a Telegram account through one managed MTProto session. A person can search their history from the command line, an archiver can save original attachments, and a test runner can interact with one bot without taking possession of the account.

## Explicit authority

The service owns the session of each account. Most installations have one, and [another account](architecture/several-accounts.md) never answers in its place. An operator can read conversations, send and edit messages, manage groups and channels, wait for an answer and collect discussions. An agent with a [chat key](architecture/chat-keys.md) reaches only the named chats, and the owner can approve each of its writes. A test runner can use only the bot and capabilities its [grant](architecture/scoped-testing.md) allows. All of them use the same Telegram connection.

Each client chooses the peer and the action. A file operation uses an explicit absolute path on the server, outside the checkout. The application that owns the files decides how to organize, display and retain them.

## One implementation across interfaces

| Component | Responsibility |
| --- | --- |
| `@stitchgram/shared` | Named Zod schemas, operation contracts and file formats |
| [`@stitchgram/sdk`](architecture/sdk.md) | Typed HTTP clients for operators, chat keys and bot tests, distributed as a private archive |
| `@stitchgram/core` | Telegram adapter, services, archive library, [activity journal](architecture/activity-journal.md), HTTP server, CLI and MCP |
| [macOS app](architecture/mac-app.md) | An optional view of the journal, access and service state |
| Calling application | Channel selection, editorial decisions, user interface and content storage |

The [CLI, HTTP and MCP interfaces](architecture/stitchkit-foundation.md) share service implementations. Importing the archive library opens no connection and reads no account configuration. A library caller supplies its own source.

The service and CLI are complete on macOS and Linux. The app adds a view and no capability that the other interfaces lack.

## Data ownership

- The operator protects the service configuration, Telegram session, credentials, key and grant databases, activity journal and operational logs.
- The caller owns [channel archives](architecture/channel-archive.md), media, transcripts and publication folders.
- A receiver of [incoming events](architecture/durable-events.md) owns its delivery destination, deduplication and retention policy.

StitchGram keeps evidence of what it observed. A partial archive identifies missing originals. A write whose outcome cannot be established stays uncertain until someone checks the destination. Neither case justifies inventing a result or replaying a write.
