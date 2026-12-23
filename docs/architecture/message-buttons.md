---
title: Telegram message buttons
description: Read ordinary keyboards and Rich Message buttons, select one button and interpret the result.
status: active
created: 2026-12-12 11:39 +04:00
updated: 2026-12-22 20:07 +04:00
type: architecture
---

# Telegram message buttons

Read the message immediately before selecting a button. The same [button reader](../../packages/core/src/telegram/buttons.ts) handles Rich Messages and ordinary keyboards for both the account API and [scoped bot tests](scoped-testing.md).

## Inspect a message

Set `PEER` and `MESSAGE_ID` to the target chat and message. Use an account profile and the [installed CLI](../guide/service.md#install).

```sh
stitchgram getButtons --profile local --channel "$PEER" --messageId "$MESSAGE_ID" --json
```

The reader walks the original Telegram objects. Traversing `richMessage.blocks` first lets it find buttons nested in rich text, details, embedded posts, quotations, lists, covers, collages, slideshows, table cells and captions. It then appends the rows from `replyMarkup`. It does not depend on the SDK's keyboard-only convenience methods.

A rich button row retains its columns. An inline `TextButton` gets a row of its own. All coordinates start at zero. The flattened `index` counts buttons in traversal order. Editing a message can move a button.

| Descriptor field | Meaning |
| --- | --- |
| `row`, `col`, `index` | Position in the combined keyboard |
| `text` | Concatenated visible text with wrappers traversed and custom emoji rendered via their alternative text |
| `source`, `type` | Rich content or keyboard, plus the underlying Telegram type |
| `kind` | `callback`, `reply`, `url` or `blocked` |
| `style`, `icon`, `url` | Optional display metadata and accepted navigation target |
| `data` | UTF-8 preview of callback data. Execution uses the original bytes. |
| `fingerprint` | SHA-256 fingerprint bound to the message ID, coordinates, types, visible text, navigation, action kind and callback bytes |

## Select exactly one button

Use exact text, a row and column together, or a single index. The account command can also take the fingerprint from the fresh descriptor. The service fetches the message again and compares the selected button before acting.

For example, to activate the second button on the first row, set `FINGERPRINT` to that button's fingerprint. **A callback can perform a real action in the bot.**

```sh
stitchgram clickButton --profile local --channel "$PEER" --messageId "$MESSAGE_ID" \
  --row 0 --col 1 --fingerprint "$FINGERPRINT" --json
```

| Result | Interpretation |
| --- | --- |
| HTTP 400 | Missing or conflicting selectors, invalid coordinates or unsupported action |
| HTTP 404 | Missing message, missing button or blank label |
| HTTP 409 on selection | More than one exact text match or a changed fingerprint. Read again before choosing. |
| `TELEGRAM_WRITE_OUTCOME_UNKNOWN` (HTTP 409) | A callback might have taken effect. Inspect the bot's state before considering another action. |

There is no default selection. The account API does not send the label of a reply button.

## Interpret a callback or link

A password-free callback issues one `messages.GetBotCallbackAnswer` through the [effect adapter](../../packages/core/src/telegram/effect.ts). The adapter checks the connection and passes the caller's cancellation signal with both the RPC retry count and flood sleep threshold set to zero.

A successful response contains the callback answer. Read the message or history again to see whether the bot changed its menu. A `BOT_RESPONSE_TIMEOUT` is ambiguous even with RPC code 400. StitchGram neither reports a successful null answer nor automatically repeats the action.

A URL, WebView or URL-auth button can return an inert `navigation.url`. Only HTTP(S) links without embedded user credentials qualify. The server never opens a browser or signs in. Disabled, password-protected, purchase, game, switch-inline, contact, location and unrecognized actions are blocked.

## Scoped runner differences

A scoped click requires a message ID, row, column and fingerprint. The runner checks the peer, history boundary, active grant, quotas and action key. A stale button is refused. The grant must allow writes. Following the link path also requires `allowLinks`, and a permitted reply button can send its label.

HTTP, CLI and MCP use the same schemas and server-side authorization. Reusing a scoped action key after an unknown result returns the saved outcome without dispatching the callback again.

## Regression coverage

The [reader tests](../../packages/core/src/telegram/buttons.test.ts) and [service tests](../../packages/core/src/service/buttons.test.ts) build Telegram messages with actual rich blocks and keyboard markup. They exercise nested buttons, opaque callback bytes, mixed keyboards and disabled actions.

The transport suite checks the remote interfaces. Live bot behavior requires a separately authorized test.
