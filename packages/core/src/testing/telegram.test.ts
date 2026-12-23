import { expect, spyOn, test } from 'bun:test';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { RPCError } from 'teleproto/errors';
import { StringSession } from 'teleproto/sessions';
import { TestStore } from './store';
import { testingTelegram } from './telegram';

const input = {
  peer: '123',
  subject: 'runner',
  project: 'acme/shop',
  task: 'exercise',
  durationMinutes: 30,
  maxReads: 20,
  maxWrites: 3,
  allowWrites: true,
  allowMedia: false,
  effectsAcknowledged: true as const,
};

test('rich scoped callbacks share coordinates and fingerprints, retain reply policy and never replay unknown', async () => {
  const store = new TestStore(':memory:');
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const bot = new Api.User({ id: bigInt(123), bot: true });
  function entity(value: EntityLike): Promise<Entity>;
  function entity(value: EntityLike[]): Promise<Entity[]>;
  async function entity(value: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    return Array.isArray(value) ? value.map(() => bot) : bot;
  }
  client.getEntity = entity;
  client.getInputEntity = async () =>
    new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) });
  const me = spyOn(client, 'getMe').mockResolvedValue(
    new Api.User({ id: bigInt(42), self: true }),
  );
  const button = new Api.PageButton({
    text: new Api.TextPlain({ text: 'Next' }),
    type: new Api.InlineButtonTypeCallback({ data: Buffer.from([0, 255, 128]) }),
  });
  const m = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: '',
  });
  m.richMessage = new Api.RichMessage({
    blocks: [
      new Api.PageBlockDetails({
        title: new Api.TextPlain({ text: 'Details' }),
        blocks: [
          new Api.PageBlockButtonRow({
            buttons: [
              button,
              new Api.PageButton({
                text: new Api.TextPlain({ text: 'Open' }),
                type: new Api.InlineButtonTypeUrl({ url: 'https://example.com' }),
              }),
              new Api.PageButton({
                text: new Api.TextPlain({ text: 'Disabled' }),
                type: new Api.InlineButtonTypeDisabled(),
              }),
            ],
          }),
        ],
      }),
    ],
    photos: [],
    documents: [],
  });
  const read = spyOn(client, 'getMessages').mockResolvedValue(
    Object.assign([m], { total: 1 }),
  );
  const invoke = spyOn(client, 'invoke').mockResolvedValue(
    new Api.messages.BotCallbackAnswer({ cacheTime: 0, message: 'accepted' }),
  );
  const { grant } = store.issue(
    { ...input, maxWrites: 20, allowLinks: true },
    '42',
    'fixture',
    0,
  );
  const runner = testingTelegram(client, store);
  async function buttons(key: string) {
    const result = await runner.run(grant.id, {
      actionKey: key,
      action: { operation: 'message', messageId: 12 },
    });
    const found = result.messages?.[0]?.buttons;
    if (!found) throw new Error('message missing');
    return found;
  }
  try {
    const found = await buttons('rich-read-001');
    const first = found[0];
    const link = found[1];
    if (!first || !link) throw new Error('rich buttons missing');
    const action = {
      operation: 'click',
      messageId: 12,
      row: first.row,
      col: first.col,
      fingerprint: first.fingerprint,
    } satisfies Parameters<typeof runner.run>[1]['action'];
    expect(
      await runner.run(grant.id, { actionKey: 'rich-click-001', action }),
    ).toMatchObject({ outcome: 'succeeded', callbackText: 'accepted' });
    const request = invoke.mock.calls[0]?.[0];
    if (!(request instanceof Api.messages.GetBotCallbackAnswer))
      throw new Error('wrong request');
    expect(request.data).toEqual(Buffer.from([0, 255, 128]));
    expect(
      await runner.run(grant.id, {
        actionKey: 'rich-url-001',
        action: { ...action, col: link.col, fingerprint: link.fingerprint },
      }),
    ).toMatchObject({
      outcome: 'succeeded',
      navigation: { url: 'https://example.com/' },
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    const disabled = found[2];
    if (!disabled) throw new Error('disabled button missing');
    expect(
      await runner.run(grant.id, {
        actionKey: 'rich-disabled-001',
        action: { ...action, col: disabled.col, fingerprint: disabled.fingerprint },
      }),
    ).toMatchObject({ outcome: 'refused', code: 'BUTTON_TYPE_DENIED' });
    expect(invoke).toHaveBeenCalledTimes(1);
    button.type = new Api.InlineButtonTypeCallback({ data: Buffer.from('changed') });
    expect(
      await runner.run(grant.id, { actionKey: 'rich-stale-001', action }),
    ).toMatchObject({ outcome: 'refused', code: 'STALE_BUTTON' });
    const fresh = (await buttons('rich-read-002'))[0];
    if (!fresh) throw new Error('fresh button missing');
    invoke.mockRejectedValue(new RPCError('BOT_RESPONSE_TIMEOUT', request, 400));
    const unknown = {
      actionKey: 'rich-unknown-001',
      action: { ...action, fingerprint: fresh.fingerprint },
    };
    expect(await runner.run(grant.id, unknown)).toMatchObject({
      outcome: 'unknown',
      code: 'TELEGRAM_OUTCOME_UNKNOWN',
    });
    expect(await runner.run(grant.id, unknown)).toMatchObject({ outcome: 'unknown' });
    expect(invoke).toHaveBeenCalledTimes(2);
    m.richMessage = undefined;
    m.replyMarkup = new Api.ReplyKeyboardMarkup({
      rows: [
        new Api.KeyboardButtonRow({
          buttons: [
            new Api.KeyboardButton({ text: 'Reply', type: new Api.ButtonTypeDefault() }),
          ],
        }),
      ],
    });
    const reply = (await buttons('reply-read-001'))[0];
    if (!reply) throw new Error('reply button missing');
    invoke.mockResolvedValue(
      new Api.UpdateShortSentMessage({
        id: 13,
        pts: 1,
        ptsCount: 1,
        date: 1700000000,
        out: true,
      }),
    );
    expect(
      await runner.run(grant.id, {
        actionKey: 'reply-click-001',
        action: { ...action, fingerprint: reply.fingerprint },
      }),
    ).toMatchObject({ outcome: 'succeeded', messageId: 13 });
    expect(invoke.mock.calls.at(-1)?.[0]).toBeInstanceOf(Api.messages.SendMessage);

    const reached = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<Api.UpdateShortSentMessage>();
    invoke.mockImplementationOnce(() => {
      reached.resolve();
      return answer.promise;
    });
    const pressIntent = '1'.repeat(64);
    const key = 'parallel-press';
    const pressAction = { ...action, fingerprint: reply.fingerprint, pressIntent };
    const firstPress = runner.run(grant.id, { actionKey: key, action: pressAction });
    try {
      await reached.promise;
      expect(
        await runner.run(grant.id, {
          actionKey: key,
          action: { ...pressAction, messageId: 15, fingerprint: '2'.repeat(64) },
        }),
      ).toMatchObject({
        outcome: 'running',
        press: { intent: pressIntent, messageId: 12 },
      });
      expect(invoke).toHaveBeenCalledTimes(4);
    } finally {
      answer.resolve(
        new Api.UpdateShortSentMessage({
          id: 14,
          pts: 2,
          ptsCount: 1,
          date: 1700000001,
          out: true,
        }),
      );
      await firstPress;
    }
    expect(store.receipt(grant.id, key)).toMatchObject({
      receipt: {
        outcome: 'succeeded',
        operation: 'click',
        messageId: 14,
        press: { messageId: 12 },
      },
    });
  } finally {
    invoke.mockRestore();
    read.mockRestore();
    me.mockRestore();
    store.close();
    await client.destroy();
  }
});

test('rich media follows a visible block and permission, including revocation during download', async () => {
  const store = new TestStore(':memory:');
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const bot = new Api.User({ id: bigInt(123), bot: true });
  function entity(value: EntityLike): Promise<Entity>;
  function entity(value: EntityLike[]): Promise<Entity[]>;
  async function entity(value: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    return Array.isArray(value) ? value.map(() => bot) : bot;
  }
  client.getEntity = entity;
  const me = spyOn(client, 'getMe').mockResolvedValue(
    new Api.User({ id: bigInt(42), self: true }),
  );
  const peer = new Api.PeerUser({ userId: bot.id });
  const message = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: peer,
    message: '',
  });
  const preview = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const original = Buffer.alloc(520_000, 7);
  const photo = new Api.Photo({
    id: bigInt(50),
    accessHash: bigInt(60),
    fileReference: Buffer.from('private-fixture'),
    date: message.date,
    dcId: 2,
    sizes: [
      new Api.PhotoSize({ type: 'm', w: 10, h: 10, size: preview.length }),
      new Api.PhotoSizeProgressive({
        type: 'x',
        w: 50,
        h: 60,
        sizes: [2000, original.length],
      }),
    ],
  });
  const hidden = new Api.Photo({ ...photo, id: bigInt(51) });
  const caption = new Api.PageCaption({
    text: new Api.TextPlain({ text: 'A photo' }),
    credit: new Api.TextEmpty(),
  });
  const block = new Api.PageBlockPhoto({ photoId: photo.id, caption });
  message.richMessage = new Api.RichMessage({
    blocks: [
      new Api.PageBlockDetails({
        title: new Api.TextPlain({ text: 'Details' }),
        blocks: [block],
      }),
    ],
    photos: [photo, hidden],
    documents: [],
  });
  const read = spyOn(client, 'getMessages').mockResolvedValue(
    Object.assign([message], { total: 1 }),
  );
  const requests: string[] = [];
  const getFile = spyOn(client, 'invoke').mockImplementation(async (request) => {
    if (
      !(request instanceof Api.upload.GetFile) ||
      !(request.location instanceof Api.InputPhotoFileLocation)
    )
      throw new Error('expected photo request');
    expect(request.location.id.equals(photo.id)).toBe(true);
    const size = request.location.thumbSize;
    requests.push(size);
    return new Api.upload.File({
      type: new Api.storage.FileJpeg(),
      mtime: 0,
      bytes: size === 'm' ? preview : original,
    });
  });
  const { grant } = store.issue({ ...input, allowMedia: true }, '42', 'fixture', 0);
  const runner = testingTelegram(client, store);
  const run = (actionKey: string, action: Parameters<typeof runner.run>[1]['action']) =>
    runner.run(grant.id, { actionKey, action });
  try {
    const projected = await run('nested-rich-read', {
      operation: 'message',
      messageId: message.id,
    });
    const fingerprint =
      projected.messages?.[0]?.blocks?.[0]?.blocks?.[0]?.media?.fingerprint;
    if (!fingerprint) throw new Error('missing rich photo selector');
    expect(JSON.stringify(projected)).not.toContain('private-fixture');
    const media = { operation: 'media', messageId: message.id, fingerprint } as const;
    expect(await run('rich-preview', media)).toMatchObject({
      outcome: 'succeeded',
      media: { mime: 'image/jpeg', base64: preview.toString('base64') },
    });
    const full = await run('rich-original', { ...media, original: true });
    expect(full.outcome).toBe('succeeded');
    expect(Buffer.from(full.media?.base64 ?? '', 'base64').equals(original)).toBe(true);
    expect(store.receipt(grant.id, 'rich-original')).toEqual({
      receipt: {
        actionKey: 'rich-original',
        operation: 'media',
        outcome: 'succeeded',
        code: 'PAYLOAD_NOT_RETAINED',
      },
    });
    expect(requests).toEqual(['m', 'x']);

    block.photoId = hidden.id;
    expect(await run('rich-old-selector', media)).toMatchObject({
      outcome: 'refused',
      code: 'STALE_MEDIA',
    });
    block.photoId = photo.id;
    message.peerId = new Api.PeerUser({ userId: bigInt(999) });
    expect(await run('rich-wrong-peer', media)).toMatchObject({
      outcome: 'refused',
      code: 'MESSAGE_OUTSIDE_SCOPE',
    });
    message.peerId = peer;
    expect(await run('rich-wrong-message', { ...media, messageId: 13 })).toMatchObject({
      outcome: 'refused',
      code: 'MESSAGE_NOT_FOUND',
    });
    expect(getFile).toHaveBeenCalledTimes(2);

    getFile.mockImplementationOnce(async () => {
      store.revoke(grant.id);
      return new Api.upload.File({
        type: new Api.storage.FileJpeg(),
        mtime: 0,
        bytes: preview,
      });
    });
    expect(await run('rich-revoked', media)).toMatchObject({
      outcome: 'refused',
      code: 'GRANT_REVOKED',
    });
    const denied = store.issue(input, '42', 'fixture', 0).grant;
    await expect(
      runner.run(denied.id, { actionKey: 'rich-denied', action: media }),
    ).rejects.toThrow('MEDIA_DISABLED');
    expect(getFile).toHaveBeenCalledTimes(3);
  } finally {
    getFile.mockRestore();
    read.mockRestore();
    me.mockRestore();
    store.close();
    await client.destroy();
  }
});

test('real Telegram adapter filters peer and raw metadata, fingerprint and button class before effects; unknown is never replayed', async () => {
  const s = new TestStore(':memory:');
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const bot = new Api.User({
    id: bigInt(123),
    bot: true,
    firstName: 'Fixture',
  });
  let effects = 0;
  const m = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: 'Choose',
    replyMarkup: new Api.ReplyInlineMarkup({
      rows: [
        new Api.KeyboardInlineButtonRow({
          buttons: [
            new Api.KeyboardInlineButton({
              text: 'Go',
              type: new Api.InlineButtonTypeCallback({
                data: Buffer.from('go'),
              }),
            }),
            new Api.KeyboardInlineButton({
              text: 'Open',
              type: new Api.InlineButtonTypeUrl({ url: 'https://example.com' }),
            }),
          ],
        }),
      ],
    }),
  });
  spyOn(client, 'getMe').mockResolvedValue(new Api.User({ id: bigInt(42), self: true }));
  function entity(input: EntityLike): Promise<Entity>;
  function entity(input: EntityLike[]): Promise<Entity[]>;
  async function entity(input: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    return Array.isArray(input) ? input.map(() => bot) : bot;
  }
  client.getEntity = entity;
  client.getMessages = async () => Object.assign([m], { total: 1 });
  client.getInputEntity = async () =>
    new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) });
  client.invoke = async () => {
    effects++;
    throw new Error('connection lost after dispatch');
  };
  const g = s.issue(input, '42', 'fixture', 10);
  const t = testingTelegram(client, s);
  const history = await t.run(g.grant.id, {
    actionKey: 'history-001',
    action: { operation: 'history', limit: 5 },
  });
  const [msg] = history.messages ?? [];
  const [press, link] = msg?.buttons ?? [];
  if (!press || !link) throw new Error('The message has two buttons');
  expect(JSON.stringify(msg)).not.toContain('raw');
  expect(link.kind).toBe('url');
  const a = {
    operation: 'click' as const,
    messageId: 12,
    row: 0,
    col: 0,
    fingerprint: press.fingerprint,
  };
  expect((await t.run(g.grant.id, { actionKey: 'click-001', action: a })).outcome).toBe(
    'unknown',
  );
  expect((await t.run(g.grant.id, { actionKey: 'click-001', action: a })).outcome).toBe(
    'unknown',
  );
  expect(effects).toBe(1);
  expect(
    (
      await t.run(g.grant.id, {
        actionKey: 'click-002',
        action: { ...a, col: 1, fingerprint: link.fingerprint },
      })
    ).code,
  ).toBe('BUTTON_TYPE_DENIED');
  expect(effects).toBe(1);
  m.peerId = new Api.PeerUser({ userId: bigInt(456) });
  expect(
    (
      await t.run(g.grant.id, {
        actionKey: 'message-01',
        action: { operation: 'message', messageId: 12 },
      })
    ).code,
  ).toBe('MESSAGE_OUTSIDE_SCOPE');
  expect(effects).toBe(1);
  s.close();
});

test('successful send and callback have receipts; revocation or abort during preparation prevents dispatch', async () => {
  const s = new TestStore(':memory:');
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const bot = new Api.User({
    id: bigInt(123),
    bot: true,
    firstName: 'Fixture',
  });
  spyOn(client, 'getMe').mockResolvedValue(new Api.User({ id: bigInt(42), self: true }));
  function entity(input: EntityLike): Promise<Entity>;
  function entity(input: EntityLike[]): Promise<Entity[]>;
  async function entity(input: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    return Array.isArray(input) ? input.map(() => bot) : bot;
  }
  client.getEntity = entity;
  const m = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: 'Choose',
    replyMarkup: new Api.ReplyInlineMarkup({
      rows: [
        new Api.KeyboardInlineButtonRow({
          buttons: [
            new Api.KeyboardInlineButton({
              text: 'Go',
              type: new Api.InlineButtonTypeCallback({
                data: Buffer.from('go'),
              }),
            }),
          ],
        }),
      ],
    }),
  });
  client.getMessages = async () => Object.assign([m], { total: 1 });
  client.getInputEntity = async () =>
    new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) });
  let effects = 0;
  const invoked = spyOn(client, 'invoke');
  invoked.mockImplementation(async () => {
    effects++;
    return new Api.UpdateShortSentMessage({
      id: 13,
      pts: 1,
      ptsCount: 1,
      date: 1700000001,
    });
  });
  const g = s.issue({ ...input, maxWrites: 10, allowMedia: true }, '42', 'fixture', 10);
  const t = testingTelegram(client, s);
  expect(
    (
      await t.run(g.grant.id, {
        actionKey: 'send-good-01',
        action: { operation: 'send', text: 'fixture' },
      })
    ).messageId,
  ).toBe(13);
  const history = await t.run(g.grant.id, {
    actionKey: 'history-good',
    action: { operation: 'history', limit: 5 },
  });
  const button = history.messages?.[0]?.buttons[0];
  if (!button) throw new Error('The message has a button');
  invoked.mockImplementation(async () => {
    effects++;
    return new Api.messages.BotCallbackAnswer({
      cacheTime: 0,
      message: 'done',
    });
  });
  expect(
    (
      await t.run(g.grant.id, {
        actionKey: 'click-good-1',
        action: {
          operation: 'click',
          messageId: 12,
          row: 0,
          col: 0,
          fingerprint: button.fingerprint,
        },
      })
    ).callbackText,
  ).toBe('done');

  m.media = new Api.MessageMediaPhoto({
    photo: new Api.Photo({
      id: bigInt(1),
      accessHash: bigInt(2),
      fileReference: Buffer.alloc(0),
      date: 1700000000,
      sizes: [new Api.PhotoSize({ type: 'm', w: 200, h: 200, size: 4 })],
      dcId: 1,
    }),
  });
  invoked.mockImplementation(async (request) => {
    expect(request).toBeInstanceOf(Api.upload.GetFile);
    return new Api.upload.File({
      type: new Api.storage.FileJpeg(),
      mtime: 1700000000,
      bytes: Buffer.from([255, 216, 255, 217]),
    });
  });
  const media = await t.run(g.grant.id, {
    actionKey: 'photo-good-01',
    action: { operation: 'media', messageId: 12 },
  });
  expect(media.outcome).toBe('succeeded');
  expect(media.media?.mime).toBe('image/jpeg');
  expect(media.media?.base64).toBe('/9j/2Q==');
  client.getInputEntity = async () => {
    s.revoke(g.grant.id);
    return new Api.InputPeerUser({
      userId: bigInt(123),
      accessHash: bigInt(1),
    });
  };
  expect(
    (
      await t.run(g.grant.id, {
        actionKey: 'send-revoked',
        action: { operation: 'send', text: 'do not send' },
      })
    ).code,
  ).toBe('GRANT_REVOKED');
  expect(effects).toBe(2);
  const boundedHistory = await t.issue(input);
  expect(boundedHistory.grant.minMessageId).toBe(12);
  s.revoke(boundedHistory.grant.id);
  const fullHistory = await t.issue({ ...input, includeHistory: true });
  expect(fullHistory.grant.minMessageId).toBe(0);
  s.close();
});

test('disconnect during entity preparation refuses before invoke; after-dispatch loss remains unknown and deduplicated', async () => {
  const store = new TestStore(':memory:');
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  let connected = true;
  Object.defineProperty(client, 'connected', { get: () => connected });
  spyOn(client, 'getMe').mockResolvedValue(new Api.User({ id: bigInt(42), self: true }));
  const bot = new Api.User({ id: bigInt(123), bot: true });
  function entity(input: EntityLike): Promise<Entity>;
  function entity(input: EntityLike[]): Promise<Entity[]>;
  async function entity(input: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    return Array.isArray(input) ? input.map(() => bot) : bot;
  }
  client.getEntity = entity;
  const prepare = spyOn(client, 'getInputEntity').mockImplementation(async () => {
    connected = false;
    return new Api.InputPeerUser({
      userId: bigInt(123),
      accessHash: bigInt(1),
    });
  });
  const invoke = spyOn(client, 'invoke').mockRejectedValue(
    new Error('connection lost after dispatch'),
  );
  const { grant } = store.issue({ ...input, maxWrites: 10 }, '42', 'fixture', 0);
  const runner = testingTelegram(client, store);
  try {
    expect(
      await runner.run(grant.id, {
        actionKey: 'pre-dispatch-loss',
        action: { operation: 'send', text: 'do not send' },
      }),
    ).toMatchObject({ outcome: 'refused', code: 'TELEGRAM_UNAVAILABLE' });
    expect(invoke).not.toHaveBeenCalled();
    connected = true;
    prepare.mockResolvedValue(
      new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) }),
    );
    const late = {
      actionKey: 'post-dispatch-loss',
      action: { operation: 'send', text: 'fixture' },
    } satisfies Parameters<typeof runner.run>[1];
    expect(await runner.run(grant.id, late)).toMatchObject({
      outcome: 'unknown',
      code: 'TELEGRAM_OUTCOME_UNKNOWN',
    });
    expect(await runner.run(grant.id, late)).toMatchObject({
      outcome: 'unknown',
      code: 'TELEGRAM_OUTCOME_UNKNOWN',
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
    await client.destroy();
  }
});

test('a bot the issuing account never met is found by its username, and without one the refusal names the cure', async () => {
  const store = new TestStore(':memory:');
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const known = new Map<string, Api.User>();
  const notCached = () =>
    new Error(
      'Could not find the input entity for {"userId":"123","className":"PeerUser"}.',
    );
  function entity(value: EntityLike): Promise<Entity>;
  function entity(value: EntityLike[]): Promise<Entity[]>;
  async function entity(value: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    const found = known.get(String(value));
    if (!found || Array.isArray(value)) throw notCached();
    return found;
  }
  client.getEntity = entity;
  spyOn(client, 'getMe').mockResolvedValue(new Api.User({ id: bigInt(42), self: true }));
  spyOn(client, 'getMessages').mockResolvedValue(Object.assign([], { total: 0 }));
  const bot = new Api.User({
    id: bigInt(123),
    bot: true,
    username: 'acme_shop_bot',
    accessHash: bigInt(7),
  });
  const resolve = spyOn(client, 'invoke').mockImplementation(async (request) => {
    if (!(request instanceof Api.contacts.ResolveUsername))
      throw new Error('unexpected request');
    if (request.username === 'acme_shop_bot') {
      known.set('123', bot);
      return new Api.contacts.ResolvedPeer({
        peer: new Api.PeerUser({ userId: bigInt(123) }),
        chats: [],
        users: [bot],
      });
    }
    if (request.username === 'other_bot')
      return new Api.contacts.ResolvedPeer({
        peer: new Api.PeerUser({ userId: bigInt(999) }),
        chats: [],
        users: [new Api.User({ id: bigInt(999), bot: true, username: 'other_bot' })],
      });
    throw new RPCError('USERNAME_NOT_OCCUPIED', request, 400);
  });
  const runner = testingTelegram(client, store);

  // A missing username yields an actionable refusal.
  await expect(runner.issue({ ...input })).rejects.toMatchObject({
    code: 'BOT_UNKNOWN_TO_ACCOUNT',
    status: 404,
    message: expect.stringContaining('botUsername'),
  });
  expect(resolve).not.toHaveBeenCalled();
  // A username that resolves to a different bot must never grant access.
  await expect(
    runner.issue({ ...input, botUsername: 'other_bot' }),
  ).rejects.toMatchObject({
    code: 'BOT_UNKNOWN_TO_ACCOUNT',
    message: expect.stringContaining('does not match'),
  });
  await expect(
    runner.issue({ ...input, botUsername: 'missing_bot' }),
  ).rejects.toMatchObject({
    code: 'BOT_USERNAME_NOT_FOUND',
  });

  const { grant } = await runner.issue({ ...input, botUsername: 'acme_shop_bot' });
  expect(grant).toMatchObject({
    peer: '123',
    botName: 'acme_shop_bot',
    botUsername: 'acme_shop_bot',
  });
  // The grant still resolves its verified bot after cache eviction.
  known.clear();
  expect(
    await runner.run(grant.id, {
      actionKey: 'never-met-read-01',
      action: { operation: 'history', limit: 5 },
    }),
  ).toMatchObject({ outcome: 'succeeded' });
  expect(resolve).toHaveBeenCalledTimes(4);
});
