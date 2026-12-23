import { expect, spyOn, test } from 'bun:test';
import { telegramOutputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { StringSession } from 'teleproto/sessions';
import { readService } from './read';

test('unread dialog kinds are stable across personal, channel and group results', () => {
  const dialog = { id: '1', title: 'Example', unread: 1 };
  const kinds = ['private', 'group', 'channel'] as const;
  const dialogs = kinds.map((kind) => ({ ...dialog, kind }));
  const schema = telegramOutputs.unreadDialogs;
  expect(schema.parse({ ok: true, dialogs }).dialogs).toEqual(dialogs);
  expect(
    schema.safeParse({ ok: true, dialogs: [{ ...dialog, kind: 'other' }] }).success,
  ).toBe(false);
});

test('getButtons reads native Rich Message rows without SDK button mocks', async () => {
  const entity = new Api.User({ id: bigInt(123), bot: true });
  class FixtureClient extends TelegramClient {
    override getEntity(input: EntityLike): Promise<Entity>;
    override getEntity(input: EntityLike[]): Promise<Entity[]>;
    override async getEntity(
      input: EntityLike | EntityLike[],
    ): Promise<Entity | Entity[]> {
      return Array.isArray(input) ? input.map(() => entity) : entity;
    }
  }
  const client = new FixtureClient(new StringSession(''), 1, 'fixture', {});
  const message = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: '',
  });
  message.richMessage = new Api.RichMessage({
    blocks: [
      new Api.PageBlockHeading2({ text: new Api.TextPlain({ text: 'Example' }) }),
      new Api.PageBlockPhoto({
        photoId: bigInt(7),
        caption: new Api.PageCaption({
          text: new Api.TextPlain({ text: 'Preview' }),
          credit: new Api.TextPlain({ text: '' }),
        }),
      }),
      ...['Choose', 'Next', 'Back'].map(
        (label) =>
          new Api.PageBlockButtonRow({
            buttons: [
              new Api.PageButton({
                text: new Api.TextPlain({ text: label }),
                type: new Api.InlineButtonTypeCallback({ data: Buffer.from(label) }),
              }),
            ],
          }),
      ),
    ],
    photos: [new Api.PhotoEmpty({ id: bigInt(7) })],
    documents: [],
  });
  const getMessages = spyOn(client, 'getMessages').mockResolvedValue(
    Object.assign([message], { total: 1 }),
  );
  try {
    const result = await readService(client).getButtons({
      channel: '123',
      messageId: 12,
    });
    expect(result.buttons.map((row) => row.map((button) => button.text))).toEqual([
      ['Choose'],
      ['Next'],
      ['Back'],
    ]);
    expect(
      result.buttons.map((row) => row.map((button) => [button.row, button.col])),
    ).toEqual([[[0, 0]], [[1, 0]], [[2, 0]]]);
  } finally {
    getMessages.mockRestore();
  }
});

test('getButtons exposes URL button targets while callback buttons have no URL', async () => {
  const entity = new Api.User({ id: bigInt(123), bot: true });
  class FixtureClient extends TelegramClient {
    override getEntity(input: EntityLike): Promise<Entity>;
    override getEntity(input: EntityLike[]): Promise<Entity[]>;
    override async getEntity(
      input: EntityLike | EntityLike[],
    ): Promise<Entity | Entity[]> {
      return Array.isArray(input) ? input.map(() => entity) : entity;
    }
  }
  const client = new FixtureClient(new StringSession(''), 1, 'fixture', {});
  const message = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: 'Choose',
  });
  const url = 'https://example.com/auth/complete?token=fixture';
  message.replyMarkup = new Api.ReplyInlineMarkup({
    rows: [
      new Api.KeyboardInlineButtonRow({
        buttons: [
          new Api.KeyboardInlineButton({
            text: 'Sign in',
            type: new Api.InlineButtonTypeUrl({ url }),
          }),
          new Api.KeyboardInlineButton({
            text: 'Continue',
            type: new Api.InlineButtonTypeCallback({
              data: Buffer.from('next'),
            }),
          }),
        ],
      }),
    ],
  });
  const getMessages = spyOn(client, 'getMessages').mockResolvedValue(
    Object.assign([message], { total: 1 }),
  );
  try {
    const result = await readService(client).getButtons({
      channel: '123',
      messageId: 12,
    });
    expect(result.buttons[0]?.[0]).toMatchObject({
      row: 0,
      col: 0,
      text: 'Sign in',
      data: undefined,
      url,
    });
    expect(result.buttons[0]?.[1]).toMatchObject({
      row: 0,
      col: 1,
      text: 'Continue',
      data: 'next',
      url: undefined,
    });
  } finally {
    getMessages.mockRestore();
  }
});
