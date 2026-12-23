import { expect, test } from 'bun:test';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { buttonFingerprint, messageButtonRows, selectMessageButton } from './buttons';

const text = (value: string) => new Api.TextPlain({ text: value });
const callback = (value: string) =>
  new Api.PageButton({
    text: text(value),
    type: new Api.InlineButtonTypeCallback({ data: Buffer.from(value) }),
  });
const row = (value: string) => new Api.PageBlockButtonRow({ buttons: [callback(value)] });
function message(blocks: Api.TypePageBlock[]) {
  const value = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: '',
  });
  value.richMessage = new Api.RichMessage({ blocks, photos: [], documents: [] });
  return value;
}
function inline(value: string) {
  return new Api.TextButton({
    text: text(value),
    type: new Api.InlineButtonTypeCallback({ data: Buffer.from(value) }),
  });
}

test('rich traversal covers nested blocks, captions, inline buttons and a trailing keyboard in display order', () => {
  const emoji = callback('unused');
  emoji.text = new Api.TextConcat({
    texts: [new Api.TextCustomEmoji({ documentId: bigInt(7), alt: '➡️' }), text(' Next')],
  });
  emoji.style = new Api.RichButtonStyle({ bgPrimary: true });
  const m = message([
    new Api.PageBlockDetails({
      title: text('Details'),
      blocks: [new Api.PageBlockButtonRow({ buttons: [emoji] })],
    }),
    new Api.PageBlockParagraph({ text: new Api.TextBold({ text: inline('Inline') }) }),
    new Api.PageBlockList({
      items: [new Api.PageListItemBlocks({ blocks: [row('List')] })],
    }),
    new Api.PageBlockOrderedList({
      items: [new Api.PageListOrderedItemBlocks({ blocks: [row('Ordered')] })],
    }),
    new Api.PageBlockCover({ cover: row('Cover') }),
    new Api.PageBlockCollage({
      items: [row('Collage')],
      caption: new Api.PageCaption({ text: inline('Caption'), credit: text('') }),
    }),
    new Api.PageBlockSlideshow({
      items: [row('Slide')],
      caption: new Api.PageCaption({ text: text(''), credit: inline('Credit') }),
    }),
    new Api.PageBlockBlockquoteBlocks({ blocks: [row('Quote')], caption: text('') }),
    new Api.PageBlockEmbedPost({
      url: 'https://example.com',
      webpageId: bigInt(1),
      authorPhotoId: bigInt(2),
      author: 'fixture',
      date: 1700000000,
      blocks: [row('Embed')],
      caption: new Api.PageCaption({ text: text(''), credit: text('') }),
    }),
    new Api.PageBlockTable({
      title: text('Table'),
      rows: [
        new Api.PageTableRow({
          cells: [new Api.PageTableCell({ text: inline('Cell') })],
        }),
      ],
    }),
  ]);
  m.replyMarkup = new Api.ReplyInlineMarkup({
    rows: [
      new Api.KeyboardInlineButtonRow({
        buttons: [
          new Api.KeyboardInlineButton({
            text: 'Keyboard',
            type: new Api.InlineButtonTypeCallback({ data: Buffer.from('keyboard') }),
          }),
        ],
      }),
    ],
  });
  const rows = messageButtonRows(m);
  expect(rows.map((items) => items.map((item) => item.view.text))).toEqual([
    ['➡️ Next'],
    ['Inline'],
    ['List'],
    ['Ordered'],
    ['Cover'],
    ['Collage'],
    ['Caption'],
    ['Slide'],
    ['Credit'],
    ['Quote'],
    ['Embed'],
    ['Cell'],
    ['Keyboard'],
  ]);
  expect(rows[0]?.[0]?.view).toMatchObject({
    row: 0,
    col: 0,
    source: 'rich',
    kind: 'callback',
    style: 'primary',
  });
  expect(rows.at(-1)?.[0]?.view).toMatchObject({
    row: 12,
    col: 0,
    source: 'keyboard',
    kind: 'callback',
  });
  expect(selectMessageButton(rows, { index: 1 }).view.text).toBe('Inline');
  expect(selectMessageButton(rows, { text: 'Keyboard' }).view.row).toBe(12);
});

test('selection refuses missing, ambiguous, empty or invalid targets before execution', () => {
  const rows = messageButtonRows(message([row('Same'), row('Same'), row('')]));
  for (const selector of [
    {},
    { text: 'Same' },
    { row: 99, col: 0 },
    { index: -1 },
    { row: 0.5, col: 0 },
    { row: 0 },
    { row: 0, col: 0, index: 0 },
    { index: 2 },
  ]) {
    expect(() => selectMessageButton(rows, selector)).toThrow();
  }
  expect(selectMessageButton(rows, { row: 1, col: 0 }).view.text).toBe('Same');
});

test('fingerprints retain opaque callback bytes and invalidate changes of data or action type', () => {
  const b = callback('Next');
  b.type = new Api.InlineButtonTypeCallback({ data: Buffer.from([0, 255, 128]) });
  const first = buttonFingerprint(12, 0, 0, b);
  b.type = new Api.InlineButtonTypeCallback({ data: Buffer.from([0, 254, 128]) });
  expect(buttonFingerprint(12, 0, 0, b)).not.toBe(first);
  b.type = new Api.InlineButtonTypeUrl({ url: 'https://example.com' });
  expect(buttonFingerprint(12, 0, 0, b)).not.toBe(first);
  const disabled = callback('Disabled');
  disabled.type = new Api.InlineButtonTypeDisabled();
  expect(
    messageButtonRows(
      message([new Api.PageBlockButtonRow({ buttons: [disabled] })]),
    )[0]?.[0]?.view.kind,
  ).toBe('blocked');
});
