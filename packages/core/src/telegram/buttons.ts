import { createHash } from 'node:crypto';
import type { TelegramButton, TelegramButtonKind } from '@stitchgram/shared';
import { Api } from 'teleproto';
import { notUsable } from '../core/errors';

type NativeButton =
  Api.TypeKeyboardButton | Api.TypeKeyboardInlineButton | Api.PageButton | Api.TextButton;
export interface MessageButton {
  button: NativeButton;
  view: TelegramButton;
}
export interface ButtonSelector {
  text?: string;
  row?: number;
  col?: number;
  index?: number;
}

export function safeNavigation(value: string) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      return undefined;
    return { url: url.href };
  } catch {
    return undefined;
  }
}

export function buttonNavigation(button: NativeButton) {
  const t = button.type;
  return t instanceof Api.InlineButtonTypeUrl ||
    t instanceof Api.InlineButtonTypeUrlAuth ||
    t instanceof Api.InlineButtonTypeWebView ||
    t instanceof Api.ButtonTypeSimpleWebView
    ? safeNavigation(t.url)
    : undefined;
}

export function richText(
  text: Api.TypeRichText,
  options?: { formulas: boolean },
): string {
  if (text instanceof Api.TextCustomEmoji) return text.alt;
  if (text instanceof Api.TextMath && options?.formulas) return text.source;
  if (text instanceof Api.TextConcat)
    return text.texts.map((item) => richText(item, options)).join('');
  if ('text' in text)
    return typeof text.text === 'string' ? text.text : richText(text.text, options);
  return '';
}

function label(button: NativeButton) {
  return typeof button.text === 'string' ? button.text : richText(button.text);
}

export function buttonFingerprint(
  messageId: number,
  row: number,
  col: number,
  button: NativeButton,
) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        messageId,
        row,
        col,
        kind: button.className,
        type: button.type.className,
        navigation: buttonNavigation(button),
        text: label(button),
        effectKind: kind(button),
        data:
          button.type instanceof Api.InlineButtonTypeCallback
            ? button.type.data.toString('base64')
            : null,
      }),
    )
    .digest('hex');
}

function kind(button: NativeButton): TelegramButtonKind {
  if (
    button.type instanceof Api.InlineButtonTypeCallback &&
    !button.type.requiresPassword
  )
    return 'callback';
  if (button.type instanceof Api.ButtonTypeDefault) return 'reply';
  return buttonNavigation(button) ? 'url' : 'blocked';
}

function style(button: NativeButton): TelegramButton['style'] {
  const s = button.style;
  if (!s) return undefined;
  if (s.bgPrimary) return 'primary';
  if (s.bgDanger) return 'danger';
  if (s.bgSuccess) return 'success';
  if ('link' in s && s.link) return 'link';
  return undefined;
}

/** Rich content is visited in display order, followed by the message keyboard. */
export function messageButtonRows(message: Api.Message): MessageButton[][] {
  const rows: MessageButton[][] = [];
  function add(buttons: NativeButton[], source: TelegramButton['source']) {
    const row = rows.length;
    rows.push(
      buttons.map((button, col) => ({
        button,
        view: {
          row,
          col,
          source,
          text: label(button),
          kind: kind(button),
          type: button.type.className,
          style: style(button),
          icon:
            button.style && 'icon' in button.style && button.style.icon !== undefined
              ? String(button.style.icon)
              : undefined,
          data:
            button.type instanceof Api.InlineButtonTypeCallback
              ? button.type.data.toString('utf8')
              : undefined,
          url: buttonNavigation(button)?.url,
          fingerprint: buttonFingerprint(message.id, row, col, button),
        },
      })),
    );
  }
  function visit(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node instanceof Api.PageBlockButtonRow) {
      add(node.buttons, 'rich');
      return;
    }
    if (node instanceof Api.TextButton) {
      add([node], 'rich');
      return;
    }
    // Only the TL content edges are traversed, never media bytes, client or peer fields.
    if ('title' in node) visit(node.title);
    if ('author' in node) visit(node.author);
    if ('text' in node) visit(node.text);
    if ('texts' in node) visit(node.texts);
    if ('cover' in node) visit(node.cover);
    if ('blocks' in node) visit(node.blocks);
    if ('items' in node) visit(node.items);
    if ('rows' in node) visit(node.rows);
    if ('cells' in node) visit(node.cells);
    if ('caption' in node) visit(node.caption);
    if ('credit' in node) visit(node.credit);
  }
  visit(message.richMessage?.blocks);
  if (message.replyMarkup && 'rows' in message.replyMarkup) {
    for (const row of message.replyMarkup.rows) add(row.buttons, 'keyboard');
  }
  return rows;
}

export function selectMessageButton<T extends Pick<MessageButton, 'view'>>(
  rows: T[][],
  selector: ButtonSelector,
): T {
  const count = [
    selector.text !== undefined,
    selector.row !== undefined || selector.col !== undefined,
    selector.index !== undefined,
  ].filter(Boolean).length;
  if (count !== 1 || (selector.row === undefined) !== (selector.col === undefined))
    throw notUsable('BUTTON_SELECTOR_INVALID');
  let selected: T | undefined;
  if (selector.text !== undefined) {
    const matches = rows.flat().filter((button) => button.view.text === selector.text);
    if (matches.length > 1) throw notUsable('BUTTON_AMBIGUOUS');
    selected = matches[0];
  } else if (selector.row !== undefined && selector.col !== undefined) {
    if (
      !Number.isSafeInteger(selector.row) ||
      !Number.isSafeInteger(selector.col) ||
      selector.row < 0 ||
      selector.col < 0
    )
      throw notUsable('BUTTON_SELECTOR_INVALID');
    selected = rows[selector.row]?.[selector.col];
  } else if (selector.index !== undefined) {
    if (!Number.isSafeInteger(selector.index) || selector.index < 0)
      throw notUsable('BUTTON_SELECTOR_INVALID');
    selected = rows.flat()[selector.index];
  }
  if (!selected?.view.text.trim()) throw notUsable('BUTTON_NOT_FOUND');
  return selected;
}
