---
title: Several Telegram accounts
description: How one service holds more than one account, how a call chooses one, and what stays separate.
status: active
created: 2026-12-22 16:21 +04:00
updated: 2026-12-23 09:25 +04:00
type: architecture
---

# Several Telegram accounts

One service can hold several Telegram accounts, for example a personal one and one for work. The account from `.env` is `main` and always exists. An installation with one account needs none of the files on this page.

## Add an account

On a Mac, open **Service** in the [app](mac-app.md#several-accounts) and press **Add Account…**. The command line does the same everywhere.

1. Sign in under a new name. Use lowercase letters, digits and hyphens. The service works during the sign-in and restarts after it.

   ```sh
   stitchgram login --name work
   ```

2. Look at the state of each account.

   ```sh
   stitchgram overview_activity --json
   ```

The sign-in saves the session of `work` and adds the name to `accounts.json`. It does not touch the session of `main`. A cancelled sign-in changes nothing. If the Telegram user is already connected under another name, the new session ends at once and the command answers `ACCOUNT_ALREADY_CONNECTED`.

To sign in again later, run the same command. This time it pauses the service first, because the session of the account is in use. To remove the account, run `stitchgram logout --name work --confirm`. This also works when its session is already gone.

## Choose an account

A call without a name goes to `main`.

| Interface | How to name the account |
| --- | --- |
| CLI | `--account work`, or `"account": "work"` in the [profile](../guide/service.md#profiles) |
| TypeScript SDK | `account: "work"` in the client options |
| HTTP | The header `X-StitchGram-Account: work` |
| MCP | The same header, or the address `/mcp?account=work` |

A [chat key](chat-keys.md) or a [bot key](scoped-testing.md) belongs to the account that issued it, so its holder does not name one.

The service never replaces one account with another. It refuses the call instead.

| Code | Status | Reason |
| --- | --- | --- |
| `ACCOUNT_UNKNOWN` | 404 | No account has this name, or the account of the key is no longer configured |
| `ACCOUNT_CONFLICT` | 400, 403, 409 | The header and the address name different accounts, or a limited key belongs to another account |
| `ACCOUNT_NOT_READY` | 503 | The account has not connected yet. Nothing was sent |

## What stays separate

| | `main` | `work` |
| --- | --- | --- |
| [Session](stitchkit-foundation.md#where-the-session-is-kept) on macOS | `main in <folder>` in the login keychain | `work in <folder>` in the login keychain |
| Session on Linux | `session.txt` | `session.work.txt` |
| [Allowed recipients](stitchkit-foundation.md#destination-policy) | `watch.json` | `watch.work.json` |
| [Incoming events](durable-events.md) | `events.json` | `events.work.json` |

Every account also has its own connection, its own limit of simultaneous operations, and its own names and photos of chats. A person who may receive messages from `main` is still refused in `work`. Two accounts cannot share an event directory. The [archive](channel-archive.md#keep-up-with-the-channel) of a private chat continues only in the account that saved it.

These things belong to the whole service: the listener, the operator key, the [activity journal](activity-journal.md) and the stores of limited keys. To read the journal of one account, use `stitchgram list_activity --inAccount work`. **The operator key opens every account.** Give a chat key or a bot key to a program that needs less.

## When an account does not connect

`main` starts first, and the service does not start without it. Every [other account](../../packages/core/src/accounts/background.ts) connects in the background. A lost network or a slow login server cannot delay `main`.

| State | Meaning |
| --- | --- |
| `connecting` | The first connection is not complete |
| `ready` | The account accepts calls. `connection` says whether Telegram is connected now |
| `failed` | The last attempt failed. The service tries again after a pause of 5 seconds to 5 minutes |

The service does not repeat an attempt that only the operator can repair: a missing or signed-out session, or a second session of the same Telegram user. `problem` names the reason in `overview_activity`: `SESSION_MISSING`, `SESSION_SIGNED_OUT`, `SESSION_LOCKED`, `SESSION_NOT_PRIVATE` or `SESSION_DUPLICATE`. It is `null` when the service tries again by itself. After a new sign-in the service restarts on its own.

A wrong `accounts.json` stops the start of the service. This includes a repeated name, because two clients on one session damage it.
