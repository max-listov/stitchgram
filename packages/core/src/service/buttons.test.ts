import { expect, spyOn, test } from 'bun:test';
import { telegramOutputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { StringSession } from 'teleproto/sessions';
import { guardRecipients } from '../telegram/send-policy';
import { operationInvoker } from './invoke';
import { mutationService } from './mutation';

const recipients = (...ids: number[]) => ({
  enabled: false,
  wakeTarget: '',
  wakeOn: 'private' as const,
  until: new Date(0).toISOString(),
  replyGuard: true,
  replyAllowlist: ids.map((id) => ({ id, note: '' })),
});
async function fixture(
  run: (client: TelegramClient, message: Api.Message) => Promise<void>,
) {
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
  Object.defineProperty(client, 'connected', { get: () => true, configurable: true });
  guardRecipients(client, () => recipients(123));
  const message = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: '',
  });
  message.richMessage = new Api.RichMessage({
    blocks: [
      new Api.PageBlockButtonRow({
        buttons: [
          new Api.PageButton({
            text: new Api.TextPlain({ text: 'Next' }),
            type: new Api.InlineButtonTypeCallback({ data: Buffer.from([0, 255, 128]) }),
          }),
        ],
      }),
    ],
    photos: [],
    documents: [],
  });
  const read = spyOn(client, 'getMessages').mockResolvedValue(
    Object.assign([message], { total: 1 }),
  );
  const prepare = spyOn(client, 'getInputEntity').mockResolvedValue(
    new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) }),
  );
  try {
    await run(client, message);
  } finally {
    read.mockRestore();
    prepare.mockRestore();
    await client.destroy();
  }
}

function service(client: TelegramClient) {
  const mutations = mutationService(client);
  const invoke = operationInvoker((work, signal) =>
    work(signal ?? new AbortController().signal),
  );
  return {
    clickButton: (ctx: {
      input: Parameters<typeof mutations.clickButton>[0];
      signal?: AbortSignal;
    }) =>
      invoke(
        'clickButton',
        telegramOutputs.clickButton,
        (active) => mutations.clickButton(ctx.input, active),
        ctx.signal,
      ),
  };
}

test('account rich callback sends original bytes once and preserves no-retry and cancellation options', async () => {
  await fixture(async (client) => {
    const invoke = spyOn(client, 'invoke').mockResolvedValue(
      new Api.messages.BotCallbackAnswer({ cacheTime: 0, message: 'accepted' }),
    );
    const signal = new AbortController().signal;
    try {
      const result = await service(client).clickButton({
        input: { channel: '123', messageId: 12, text: 'Next' },
        signal,
      });
      expect(result.result).toMatchObject({ message: 'accepted' });
      expect(invoke).toHaveBeenCalledTimes(1);
      const request = invoke.mock.calls[0]?.[0];
      expect(request).toBeInstanceOf(Api.messages.GetBotCallbackAnswer);
      if (!(request instanceof Api.messages.GetBotCallbackAnswer))
        throw new Error('wrong request');
      expect(request.data).toEqual(Buffer.from([0, 255, 128]));
      expect(invoke.mock.calls[0]?.[2]).toMatchObject({
        maxRetryCount: 0,
        floodSleepThreshold: 0,
        abortSignal: signal,
      });
    } finally {
      invoke.mockRestore();
    }
  });
});

test('missing selectors, stale fingerprints, unsupported actions and reply text never dispatch', async () => {
  await fixture(async (client, message) => {
    const invoke = spyOn(client, 'invoke');
    const send = spyOn(client, 'sendMessage');
    try {
      const api = service(client);
      await expect(
        api.clickButton({ input: { channel: '123', messageId: 12 } }),
      ).rejects.toMatchObject({ code: 'BUTTON_SELECTOR_INVALID' });
      await expect(
        api.clickButton({ input: { channel: '123', messageId: 12, index: 9 } }),
      ).rejects.toMatchObject({ code: 'BUTTON_NOT_FOUND' });
      await expect(
        api.clickButton({
          input: { channel: '123', messageId: 12, index: 0, fingerprint: '0'.repeat(64) },
        }),
      ).rejects.toMatchObject({ code: 'BUTTON_CHANGED' });
      message.richMessage = undefined;
      for (const type of [
        new Api.ButtonTypeDefault(),
        new Api.ButtonTypeRequestPhone(),
        new Api.ButtonTypeRequestGeoLocation(),
      ]) {
        message.replyMarkup = new Api.ReplyKeyboardMarkup({
          rows: [
            new Api.KeyboardButtonRow({
              buttons: [new Api.KeyboardButton({ text: 'Blocked', type })],
            }),
          ],
        });
        await expect(
          api.clickButton({ input: { channel: '123', messageId: 12, index: 0 } }),
        ).rejects.toMatchObject({ code: 'BUTTON_NOT_SUPPORTED' });
      }
      for (const type of [
        new Api.InlineButtonTypeCallback({
          requiresPassword: true,
          data: Buffer.from('x'),
        }),
        new Api.InlineButtonTypeBuy(),
        new Api.InlineButtonTypeGame(),
        new Api.InlineButtonTypeDisabled(),
      ]) {
        message.replyMarkup = new Api.ReplyInlineMarkup({
          rows: [
            new Api.KeyboardInlineButtonRow({
              buttons: [new Api.KeyboardInlineButton({ text: 'Blocked', type })],
            }),
          ],
        });
        await expect(
          api.clickButton({ input: { channel: '123', messageId: 12, index: 0 } }),
        ).rejects.toMatchObject({ code: 'BUTTON_NOT_SUPPORTED' });
      }
      expect(invoke).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    } finally {
      invoke.mockRestore();
      send.mockRestore();
    }
  });
});

test('URL returns inert navigation while timeout after callback dispatch remains unknown', async () => {
  await fixture(async (client, message) => {
    const invoke = spyOn(client, 'invoke').mockRejectedValue(
      new Error('BOT_RESPONSE_TIMEOUT'),
    );
    try {
      const api = service(client);
      await expect(
        api.clickButton({ input: { channel: '123', messageId: 12, index: 0 } }),
      ).rejects.toMatchObject({
        code: 'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
        retryable: false,
      });
      expect(invoke).toHaveBeenCalledTimes(1);
      message.richMessage = undefined;
      message.replyMarkup = new Api.ReplyInlineMarkup({
        rows: [
          new Api.KeyboardInlineButtonRow({
            buttons: [
              new Api.KeyboardInlineButton({
                text: 'Open',
                type: new Api.InlineButtonTypeUrl({ url: 'https://example.com' }),
              }),
            ],
          }),
        ],
      });
      const navigation = await api.clickButton({
        input: { channel: '123', messageId: 12, index: 0 },
      });
      expect(navigation.result).toEqual({ navigation: { url: 'https://example.com/' } });
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      invoke.mockRestore();
    }
  });
});

test('disconnect during preparation and caller abort prevent callback dispatch', async () => {
  await fixture(async (client) => {
    const invoke = spyOn(client, 'invoke');
    const prepare = spyOn(client, 'getInputEntity').mockImplementation(async () => {
      Object.defineProperty(client, 'connected', {
        get: () => false,
        configurable: true,
      });
      return new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) });
    });
    try {
      await expect(
        service(client).clickButton({
          input: { channel: '123', messageId: 12, index: 0 },
        }),
      ).rejects.toMatchObject({ code: 'TELEGRAM_UNAVAILABLE' });
      Object.defineProperty(client, 'connected', { get: () => true, configurable: true });
      const controller = new AbortController();
      controller.abort();
      await expect(
        service(client).clickButton({
          input: { channel: '123', messageId: 12, index: 0 },
          signal: controller.signal,
        }),
      ).rejects.toBeDefined();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
      invoke.mockRestore();
    }
  });
});
