import { expect, test } from 'bun:test';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { dto } from './message';

const text = (value: string) => new Api.TextPlain({ text: value });
const caption = new Api.PageCaption({
  text: text('Cover caption'),
  credit: text('Photo credit'),
});
const callback = new Api.InlineButtonTypeCallback({
  data: Buffer.from('private-callback'),
});

function message(body: string) {
  return new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: body,
  });
}

test('a rich card projects ordered content, local media dimensions and nested details', () => {
  const m = message('');
  const photo = new Api.Photo({
    id: bigInt(5),
    accessHash: bigInt(805),
    fileReference: Buffer.from('private-reference'),
    date: 1700000000,
    dcId: 2,
    sizes: [
      new Api.PhotoSizeProgressive({ type: 'x', w: 800, h: 600, sizes: [21, 63] }),
      new Api.PhotoSize({ type: 'm', w: 300, h: 260, size: 80 }),
    ],
  });
  m.richMessage = new Api.RichMessage({
    photos: [photo],
    documents: [],
    blocks: [
      new Api.PageBlockPhoto({ photoId: photo.id, caption }),
      new Api.PageBlockHeading2({ text: text('Category') }),
      new Api.PageBlockParagraph({
        text: new Api.TextBold({ text: text('Description') }),
      }),
      new Api.PageBlockDetails({
        title: text('Read more'),
        blocks: [new Api.PageBlockParagraph({ text: text('Instructions') })],
      }),
      new Api.PageBlockButtonRow({
        buttons: [
          new Api.PageButton({
            text: new Api.TextConcat({
              texts: [
                new Api.TextCustomEmoji({ documentId: bigInt(601), alt: '✨' }),
                text(' Open'),
              ],
            }),
            type: callback,
            style: new Api.RichButtonStyle({ bgPrimary: true }),
          }),
        ],
      }),
    ],
  });
  const projected = dto(m);
  expect(projected.blocks).toEqual([
    {
      kind: 'media',
      media: {
        kind: 'photo',
        width: 800,
        height: 600,
        fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      caption: 'Cover caption',
      credit: 'Photo credit',
    },
    { kind: 'heading', level: 2, text: 'Category' },
    { kind: 'paragraph', text: 'Description' },
    {
      kind: 'details',
      open: false,
      text: 'Read more',
      blocks: [{ kind: 'paragraph', text: 'Instructions' }],
    },
  ]);
  expect(projected.text).toBe(
    'Cover caption\nPhoto credit\nCategory\nDescription\nRead more\nInstructions',
  );
  expect(projected.buttons[0]).toMatchObject({
    row: 0,
    col: 0,
    text: '✨ Open',
    style: 'primary',
  });
  expect(projected.buttons[0]).not.toHaveProperty('icon_custom_emoji_id');
  expect(JSON.stringify(projected)).not.toMatch(
    /accessHash|fileReference|private-callback|richMessage|peerId|className/,
  );
});

test('ordinary messages have no rich blocks and preserve optional keyboard display fields', () => {
  const m = message('Existing text');
  m.replyMarkup = new Api.ReplyInlineMarkup({
    rows: [
      new Api.KeyboardInlineButtonRow({
        buttons: [
          new Api.KeyboardInlineButton({
            text: 'Styled',
            type: callback,
            style: new Api.KeyboardButtonStyle({
              bgSuccess: true,
              icon: bigInt('9223372036854775807'),
            }),
          }),
          new Api.KeyboardInlineButton({ text: 'Ordinary', type: callback }),
        ],
      }),
    ],
  });
  const projected = dto(m);
  expect(projected.text).toBe('Existing text');
  expect(projected).not.toHaveProperty('blocks');
  expect(projected.buttons[0]).toMatchObject({
    style: 'success',
    icon_custom_emoji_id: '9223372036854775807',
  });
  expect(projected.buttons[1]).not.toHaveProperty('style');
  expect(projected.buttons[1]).not.toHaveProperty('icon_custom_emoji_id');
});

test('inline formulas and valid document dimensions survive the rich projection', () => {
  const m = message('');
  const video = new Api.Document({
    id: bigInt(10),
    accessHash: bigInt(11),
    fileReference: Buffer.alloc(0),
    date: 1700000000,
    mimeType: 'video/mp4',
    size: bigInt(1024),
    dcId: 2,
    attributes: [
      new Api.DocumentAttributeVideo({ w: 0, h: 0, duration: 1 }),
      new Api.DocumentAttributeImageSize({ w: 320, h: 240 }),
      new Api.DocumentAttributeAnimated(),
    ],
  });
  m.richMessage = new Api.RichMessage({
    photos: [],
    documents: [video],
    blocks: [
      new Api.PageBlockParagraph({
        text: new Api.TextConcat({
          texts: [text('Result: '), new Api.TextMath({ source: 'a+b' })],
        }),
      }),
      new Api.PageBlockVideo({ videoId: video.id, caption }),
    ],
  });
  expect(dto(m).blocks).toMatchObject([
    { kind: 'paragraph', text: 'Result: a+b' },
    { kind: 'media', media: { kind: 'animation', width: 320, height: 240 } },
  ]);
});
