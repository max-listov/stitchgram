import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  approval,
  chatKeyOperations,
  clientOriginHeader,
  encodeClientOrigin,
  telegramContract,
} from '@stitchgram/shared';
import { createStitchGramKeyClient, StitchGramError } from '@stitchgram/shared/sdk';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { z } from 'zod';
import { profileStore } from '../cli/profile';
import { environment } from '../env';
import { twoAccounts } from '../testing/fixture-accounts';
import {
  dialogOf,
  fixture,
  inChannel,
  textMessage,
  withFriend,
} from '../testing/fixture-client';
import { keyRules } from './key-rules';
import { ChatKeyStore } from './key-store';
import { heardDecision } from './keys';

const app = { 'x-fixture-app': 'yes' };
/** The library sends plain numbers here, although the type says objects. */
const asks = (ids: readonly unknown[], id: number) =>
  ids.some(
    (item) =>
      item === id ||
      (typeof item === 'object' && item !== null && 'id' in item && item.id === id),
  );
/** Telegram sends sign-in codes from this account. */
const codes = new Api.User({
  id: bigInt(777000),
  accessHash: bigInt(1),
  firstName: 'Service Codes',
});
/** Nina's chat holds message 11, the news channel holds message 21. */
const telegram = (request: Api.AnyRequest) => {
  if (request instanceof Api.messages.GetMessages)
    return new Api.messages.Messages({
      messages: [
        textMessage(11, withFriend, 'See you at ten'),
        textMessage(
          12,
          new Api.PeerUser({ userId: fixture.stranger.id }),
          'Private to Sam',
        ),
      ].filter(({ id }) => asks(request.id, id)),
      topics: [],
      chats: [],
      users: [fixture.friend, fixture.stranger],
    });
  if (request instanceof Api.channels.GetMessages)
    return new Api.messages.Messages({
      messages: [textMessage(21, inChannel, 'Harbour opens at nine')].filter(({ id }) =>
        asks(request.id, id),
      ),
      topics: [],
      chats: [fixture.channel],
      users: [],
    });
  if (request instanceof Api.messages.GetDialogs) {
    return new Api.messages.Dialogs({
      dialogs: [
        dialogOf(new Api.PeerUser({ userId: fixture.stranger.id }), 12, 1),
        dialogOf(new Api.PeerUser({ userId: codes.id }), 13, 1),
        dialogOf(withFriend, 11, 1),
        dialogOf(inChannel, 21, 1),
      ],
      messages: [
        textMessage(12, new Api.PeerUser({ userId: fixture.stranger.id })),
        textMessage(13, new Api.PeerUser({ userId: codes.id })),
        textMessage(11, withFriend),
        textMessage(21, inChannel),
      ],
      topics: [],
      chats: [fixture.channel],
      users: [fixture.stranger, codes, fixture.friend],
    });
  }
  return undefined;
};

const issued = z.object({
  token: z.string(),
  key: z.object({ id: z.string(), account: z.string() }),
});
const refusal = z.object({
  error: z.object({
    code: z.string(),
    details: z.object({ approvalId: z.string().optional() }).optional(),
  }),
});
const codeOf = ({ text }: { text: string }) =>
  refusal.safeParse(JSON.parse(text)).data?.error.code ?? null;

async function withKey(
  draft: Record<string, unknown> = {},
  answer: (request: Api.AnyRequest) => unknown = telegram,
) {
  const accounts = await twoAccounts({ answer });
  const { send } = accounts;
  const made = await send('/keys/issue', {
    name: 'Support',
    chats: ['@nina_example'],
    ...draft,
  });
  if (made.status !== 200) throw new Error(made.text);
  const { token, key } = issued.parse(JSON.parse(made.text));
  const requests = accounts.clients.main.requests;
  return {
    ...accounts,
    token,
    key,
    as: (path: string, body: unknown = {}, headers = {}) =>
      send(path, body, { authorization: `Bearer ${token}`, ...headers }),
    /** Everything that changes Telegram. */
    effects: () =>
      requests.filter(
        (request) =>
          !(
            request instanceof Api.messages.GetMessages ||
            request instanceof Api.channels.GetMessages
          ),
      ),
    last: () =>
      accounts.store.list({ limit: 1, changesOnly: false, problemsOnly: false })
        .entries[0],
    [Symbol.asyncDispose]: () => accounts[Symbol.asyncDispose](),
  };
}
type Held = Awaited<ReturnType<typeof withKey>>;
const hello = { channel: '@nina_example', message: 'Hello' };
/** Asks for one write and gives its request ID. */
async function asked(held: Held, path = '/sendMessage', body: unknown = hello) {
  const answer = await held.as(path, body);
  expect([answer.status, codeOf(answer)]).toEqual([403, 'APPROVAL_REQUIRED']);
  return z
    .string()
    .parse(refusal.parse(JSON.parse(answer.text)).error.details?.approvalId);
}

test('the key client has exactly the operations that the rules open', () => {
  const open = Object.entries(keyRules)
    .filter(([, rule]) => rule !== 'closed')
    .map(([name]) => name);
  expect(Object.keys(chatKeyOperations.endpoints).sort()).toEqual(open.sort());
  expect(Object.keys(keyRules).sort()).toEqual(
    Object.keys(telegramContract.endpoints).sort(),
  );
});

test('a key reads its own chat under every name and no other chat', async () => {
  await using held = await withKey();
  for (const channel of [
    '@nina_example',
    'Nina_Example',
    'https://t.me/nina_example',
    '501',
    501,
  ]) {
    const read = await held.as('/getMessages', { channel, messageIds: [11] });
    expect([read.status, read.text.includes('See you at ten')]).toEqual([200, true]);
  }
  const before = held.clients.main.requests.length;
  for (const channel of [
    '@sam_example',
    '502',
    '@harbour_news',
    '-100700',
    'me',
    '42',
    '777000',
    'no_such_name',
  ]) {
    const read = await held.as('/getMessages', { channel, messageIds: [12] });
    expect([read.status, codeOf(read)]).toEqual([403, 'KEY_CHAT_CLOSED']);
  }
  expect(held.clients.main.requests).toHaveLength(before);
  expect(held.last()).toMatchObject({
    principal: 'key',
    key: { name: 'Support' },
    caller: 'Support',
    outcome: 'refused',
    code: 'KEY_CHAT_CLOSED',
  });
});

test('a message ID of another chat opens nothing', async () => {
  await using held = await withKey({ writing: 'allow' });
  const read = await held.as('/getMessages', { channel: 501, messageIds: [12] });
  expect(read.text).not.toContain('Private to Sam');
  for (const [path, body] of [
    ['/sendMessage', { ...hello, replyTo: 12 }],
    ['/deleteMessages', { channel: 501, messageIds: [12], confirm: true }],
    ['/react', { channel: 501, messageId: 12, emoji: '👍' }],
    ['/clickButton', { channel: 501, messageId: 12, text: 'Yes' }],
  ] as const)
    expect((await held.as(path, body)).status).toBeGreaterThanOrEqual(400);
  expect(held.effects()).toHaveLength(0);
});

test('lists name only the chats of the key, also behind other chats', async () => {
  await using held = await withKey({ chats: ['@harbour_news'] });
  for (const [path, body] of [
    ['/iterDialogs', { limit: 1 }],
    ['/unreadDialogs', { limit: 1, personalOnly: false }],
  ] as const) {
    const list = await held.as(path, body);
    expect([
      list.status,
      list.text.includes('Harbour News'),
      /Nina|Sam/.test(list.text),
    ]).toEqual([200, true, false]);
  }
  const everything = await held.send('/iterDialogs', { limit: 1 });
  expect(everything.text).toContain('Sam');
});

test('a waiting write shows the owner its purpose and belongs to the conversation that asked', async () => {
  await using held = await withKey({ writing: 'ask' });
  const purpose = 'Confirm the meeting';
  const answer = await held.as(
    '/sendMessage',
    { ...hello, purpose },
    {
      [clientOriginHeader]: encodeClientOrigin({
        app: 'stitchgram',
        via: 'cli',
        conversation: 'talk',
      }),
    },
  );
  expect(codeOf(answer)).toBe('APPROVAL_REQUIRED');
  expect(held.last()).toMatchObject({ purpose, code: 'APPROVAL_REQUIRED' });
  const [waiting] = z
    .array(approval)
    .parse(JSON.parse((await held.send('/keys/approvals', {})).text));
  expect(waiting).toMatchObject({ conversation: 'talk' });
  expect(waiting?.fields).toContainEqual({ name: 'purpose', value: purpose });
});

test('a forward takes messages only from the chats of the key', async () => {
  await using held = await withKey({ writing: 'allow' });
  const forward = (from: string) =>
    held.as('/forwardMessages', {
      from,
      to: '@nina_example',
      messageIds: [21],
      confirm: true,
    });
  expect(codeOf(await forward('@harbour_news'))).toBe('KEY_CHAT_CLOSED');
  expect(held.effects()).toHaveLength(0);
  await using wider = await withKey({
    writing: 'allow',
    chats: ['@nina_example', '@harbour_news'],
  });
  expect(
    (
      await wider.as('/forwardMessages', {
        from: '@harbour_news',
        to: '@nina_example',
        messageIds: [21],
        confirm: true,
      })
    ).status,
  ).toBe(200);
});

test('no key opens the chat with sign-in codes, also when it opens every chat', async () => {
  await using held = await withKey({ chats: null });
  for (const chats of [['777000'], [777000], ['@nina_example', '777000']])
    expect(codeOf(await held.send('/keys/issue', { name: 'Codes', chats }))).toBe(
      'KEY_CHAT_CLOSED',
    );
  for (const [path, body] of [
    ['/iterDialogs', { limit: 10 }],
    ['/unreadDialogs', { limit: 10, personalOnly: false }],
  ] as const) {
    const list = await held.as(path, body);
    expect([
      list.status,
      list.text.includes('Nina'),
      /Service Codes|777000/.test(list.text),
    ]).toEqual([200, true, false]);
    // The operator key does not open it either.
    const own = await held.send(path, body);
    expect([own.text.includes('Nina'), /Service Codes|777000/.test(own.text)]).toEqual([
      true,
      false,
    ]);
  }
});

test('a reading key cannot write, and a writing key follows the recipient list', async () => {
  await using reader = await withKey();
  expect(codeOf(await reader.as('/sendMessage', hello))).toBe('KEY_READ_ONLY');
  expect(reader.effects()).toHaveLength(0);
  await using writer = await withKey({
    chats: ['@nina_example', '@sam_example'],
    writing: 'allow',
  });
  expect((await writer.as('/sendMessage', hello)).status).toBe(200);
  expect(writer.effects()).toHaveLength(1);
  for (const [path, body] of [
    ['/sendMessage', { ...hello, channel: '@sam_example' }],
    [
      '/forwardMessages',
      { from: 501, to: '@sam_example', messageIds: [11], confirm: true },
    ],
    ['/editMessage', { channel: '@sam_example', messageId: 12, text: 'x' }],
    ['/clickButton', { channel: '@sam_example', messageId: 12, index: 0 }],
  ] as const)
    expect([path, (await writer.as(path, body)).status]).toEqual([path, 403]);
  expect(writer.effects()).toHaveLength(1);
});

test('operations and fields that lead outside the chats are closed', async () => {
  await using held = await withKey({ chats: null, writing: 'allow' });
  for (const [path, body] of [
    ['/searchGlobal', { query: 'code' }],
    ['/listContacts', {}],
    ['/findChats', { query: 'nina' }],
    [
      '/saveHistory',
      { channel: 501, since: '2026-01-01T00:00:00Z', file: '/fixture/history.json' },
    ],
    ['/transcribeMessages', { channel: 501, messageIds: [11] }],
    ['/downloadMedia', { channel: 501, messageIds: [11], dir: '/fixture' }],
    ['/readApi', { method: 'help.getConfig', params: {} }],
    [
      '/callApi',
      { method: 'account.updateStatus', params: { offline: true }, confirm: true },
    ],
  ] as const)
    expect(codeOf(await held.as(path, body))).toBe('KEY_OPERATION_CLOSED');
  for (const [path, body] of [
    ['/iterMessages', { channel: 501, from: '@sam_example' }],
    ['/iterMessages', { channel: '@harbour_news', commentsOf: 21 }],
    ['/waitForMessage', { channel: 501, from: '@sam_example', timeoutSeconds: 1 }],
    ['/sendMessage', { channel: '@harbour_news', message: 'x', commentOn: 21 }],
  ] as const)
    expect([path, codeOf(await held.as(path, body))]).toEqual([path, 'KEY_FIELD_CLOSED']);
  expect(
    codeOf(
      await held.as('/editMessage', {
        channel: 501,
        messageId: 11,
        text: 'x',
        file: '/tmp/a.jpg',
      }),
    ),
  ).toBe('KEY_FIELD_CLOSED');
  expect(
    codeOf(await held.as('/getMessages', { channel: '777000', messageIds: [1] })),
  ).toBe('KEY_CHAT_CLOSED');
  expect(held.clients.main.requests).toHaveLength(0);
});

test('a key opens neither the journal, nor the root, nor other keys', async () => {
  await using held = await withKey({ writing: 'allow' });
  const headers = { authorization: `Bearer ${held.token}` };
  for (const [path, body] of [
    ['/keys/list', {}],
    ['/keys/issue', { name: 'Mine', chats: null }],
    ['/keys/approvals', {}],
    ['/keys/update', { id: held.key.id, writing: 'allow', chats: null }],
    ['/activity/list', {}],
    ['/activity/access', {}],
    ['/recipients/add', { id: '502' }],
    ['/test-admin/grants', {}],
  ] as const)
    expect([path, (await held.as(path, body, app)).status]).toEqual([path, 403]);
  expect((await held.fetch(new Request('http://localhost/', { headers }))).status).toBe(
    403,
  );
  expect(
    (await held.fetch(new Request('http://localhost/activity/feed', { headers }))).status,
  ).toBeGreaterThanOrEqual(400);
  expect((await held.send('/key/status', {})).status).toBe(403);
  const status = await held.as('/key/status');
  expect([status.status, status.text.includes(held.token)]).toEqual([200, false]);
  expect(
    (await held.as('/key/status', {}, { 'x-stitchgram-account': 'work' })).text,
  ).toContain('ACCOUNT_CONFLICT');
});

test('an ended key and a spent limit are refused by name', async () => {
  await using held = await withKey({ durationMinutes: 5, maxReads: 1, writing: 'ask' });
  const read = () => held.as('/getMessages', { channel: 501, messageIds: [11] });
  expect((await read()).status).toBe(200);
  expect(codeOf(await read())).toBe('KEY_LIMIT_REACHED');
  await asked(held);
  held.time.now += 6 * 60_000;
  expect(codeOf(await read())).toBe('KEY_EXPIRED');
  expect(held.last()).toMatchObject({ key: { name: 'Support' }, code: 'KEY_EXPIRED' });
  expect(
    codeOf(await held.send('/keys/update', { id: held.key.id, durationMinutes: 10 })),
  ).toBe('KEY_EXPIRED');
  expect((await held.send('/keys/revoke', { id: held.key.id })).status).toBe(200);
  expect(codeOf(await read())).toBe('KEY_REVOKED');
  expect(codeOf(await held.as('/key/status'))).toBe('KEY_REVOKED');
  expect(held.keyStore.waiting()).toBe(0);
  expect(
    (
      await held.as(
        '/getMessages',
        { channel: 501, messageIds: [11] },
        { authorization: `Bearer tgk_${'a'.repeat(43)}` },
      )
    ).status,
  ).toBe(401);
});

test('a decision that the service has heard itself is made and names the program that brought it', async () => {
  await using held = await withKey({ writing: 'ask' });
  const by = { pid: 77, command: 'stitchmux', cwd: null };
  const [first, second] = [await asked(held), await asked(held)];
  // The same words in a request are not enough on a Mac: they do not come from the app.
  if (process.platform === 'darwin')
    expect(codeOf(await held.send('/keys/decide', { id: first, allow: true }))).toBe(
      'OWNER_APP_REQUIRED',
    );
  await held.decide(heardDecision({ id: first, allow: true }, by));
  await held.decide(heardDecision({ id: second, allow: false }, by));
  expect(held.effects()).toHaveLength(1);
  expect([first, second].map((id) => held.keyStore.decision(id)?.state)).toEqual([
    'succeeded',
    'denied',
  ]);
  const { entries } = held.store.list({
    limit: 10,
    caller: 'stitchmux',
    changesOnly: false,
    problemsOnly: false,
  });
  expect(entries).toHaveLength(2);
  for (const entry of entries)
    expect(entry).toMatchObject({
      operation: 'decide',
      outcome: 'succeeded',
      process: by,
    });
});

test('an allowed write is sent once with the content that the owner saw', async () => {
  await using held = await withKey({ writing: 'ask' });
  const id = await asked(held);
  expect(held.effects()).toHaveLength(0);
  const [waiting] = held.keyStore.approvals();
  expect(waiting).toMatchObject({
    id,
    operation: 'sendMessage',
    chat: { id: '501', title: 'Nina Example' },
    state: 'waiting',
  });
  expect(waiting?.fields).toContainEqual({ name: 'message', value: 'Hello' });

  const answer = held.as('/key/approval', { id, waitSeconds: 5 });
  const decisions = await Promise.all(
    [1, 2].map(() => held.send('/keys/decide', { id, allow: true }, app)),
  );
  expect(decisions.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(JSON.parse((await answer).text)).toMatchObject({
    state: 'succeeded',
    result: { ok: true, messageId: 9 },
  });
  expect(held.effects()).toHaveLength(1);
  expect(held.clients.main.last()).toMatchObject({ message: 'Hello' });
  expect(JSON.stringify(held.keyStore.approvals(true))).not.toContain('Hello');
  expect(held.keyStore.get(held.key.id).writes).toBe(1);
  const { entries } = held.store.list({
    limit: 10,
    changesOnly: false,
    problemsOnly: false,
  });
  expect(
    entries.find(
      (entry) => entry.operation === 'sendMessage' && entry.outcome === 'succeeded',
    ),
  ).toMatchObject({
    principal: 'key',
    key: { name: 'Support' },
    // The account has no dialog with this person. The name comes from the key.
    targetTitle: 'Nina Example',
  });
  // The caller waited for the decision, and that alone is no event.
  const recorded = entries.map(({ operation }) => operation);
  expect(recorded).toContain('decide');
  expect(recorded).not.toContain('approval');
  expect(
    held.store
      .list({ limit: 10, changesOnly: false, problemsOnly: true })
      .entries.map(({ code }) => code),
  ).toEqual(['APPROVAL_CLOSED']);
});

test("only the owner's app decides on a Mac, and a refused write is never sent", async () => {
  await using held = await withKey({ writing: 'ask' });
  const id = await asked(held);
  if (process.platform === 'darwin')
    expect(codeOf(await held.send('/keys/decide', { id, allow: true }))).toBe(
      'OWNER_APP_REQUIRED',
    );
  expect((await held.as('/keys/decide', { id, allow: true }, app)).status).toBe(403);
  expect(held.keyStore.waiting()).toBe(1);
  expect((await held.send('/keys/decide', { id, allow: false }, app)).status).toBe(200);
  expect(JSON.parse((await held.as('/key/approval', { id })).text)).toMatchObject({
    state: 'denied',
    code: 'OWNER_DENIED',
    result: null,
  });
  expect(held.effects()).toHaveLength(0);
});

test('the holder takes back its own waiting write, and nobody can send it after that', async () => {
  await using held = await withKey({ writing: 'ask' });
  const id = await asked(held);
  const other = issued.parse(
    JSON.parse(
      (await held.send('/keys/issue', { name: 'Other', chats: ['@nina_example'] })).text,
    ),
  );
  const foreign = await held.send(
    '/key/withdraw',
    { id },
    { authorization: `Bearer ${other.token}` },
  );
  expect([foreign.status, codeOf(foreign)]).toEqual([404, 'APPROVAL_NOT_FOUND']);
  expect(held.keyStore.waiting()).toBe(1);

  expect((await held.as('/key/withdraw', { id })).status).toBe(200);
  expect(held.keyStore.waiting()).toBe(0);
  expect(JSON.stringify(held.keyStore.approvals(true))).not.toContain('Hello');
  expect(JSON.parse((await held.as('/key/approval', { id })).text)).toMatchObject({
    state: 'withdrawn',
    code: 'WITHDRAWN',
    result: null,
  });
  const late = await held.send('/keys/decide', { id, allow: true }, app);
  expect([late.status, codeOf(late)]).toEqual([409, 'APPROVAL_CLOSED']);
  expect(codeOf(await held.as('/key/withdraw', { id }))).toBe('APPROVAL_CLOSED');
  expect(held.effects()).toHaveLength(0);
});

test('a request shows the touched messages and refuses a foreign one before the owner sees it', async () => {
  await using held = await withKey({ writing: 'ask' });
  await asked(held, '/deleteMessages', { channel: 501, messageIds: [11], confirm: true });
  expect(held.keyStore.approvals()[0]?.messages).toEqual([
    { id: 11, text: 'See you at ten' },
  ]);
  const foreign = await held.as('/deleteMessages', {
    channel: 501,
    messageIds: [12],
    confirm: true,
  });
  expect([foreign.status, codeOf(foreign)]).toEqual([404, 'MESSAGE_NOT_FOUND']);
  expect(held.keyStore.waiting()).toBe(1);
});

test('a request shows what differs from the usual, also when the value is false', async () => {
  await using held = await withKey({ writing: 'ask' });
  const fields = async (path: string, body: object) => {
    const id = await asked(held, path, body);
    return held.keyStore
      .approvals()
      .find((item) => item.id === id)
      ?.fields.filter(
        ({ name }) =>
          !['message', 'question', 'options', 'messageId', 'messageIds'].includes(name),
      );
  };
  expect(await fields('/pinMessage', { channel: 501, messageId: 11 })).toEqual([]);
  expect(
    await fields('/pinMessage', { channel: 501, messageId: 11, pinned: false }),
  ).toEqual([{ name: 'pinned', value: 'false' }]);
  expect(
    await fields('/sendPoll', {
      channel: 501,
      question: 'Tea?',
      options: ['Yes', 'No'],
      anonymous: false,
    }),
  ).toEqual([{ name: 'anonymous', value: 'false' }]);
  expect(
    await fields('/sendMessage', { ...hello, linkPreview: false, silent: false }),
  ).toEqual([{ name: 'linkPreview', value: 'false' }]);
  expect(await fields('/sendMessage', { ...hello, silent: true })).toEqual([
    { name: 'silent', value: 'true' },
  ]);
});

test('an approved press works only on the button that the owner saw', async () => {
  let label = 'Confirm';
  const bot = (request: Api.AnyRequest) => {
    if (request instanceof Api.messages.GetBotCallbackAnswer)
      return new Api.messages.BotCallbackAnswer({ cacheTime: 0, message: 'done' });
    if (!(request instanceof Api.messages.GetMessages)) return telegram(request);
    const button = new Api.KeyboardInlineButton({
      text: label,
      type: new Api.InlineButtonTypeCallback({ data: Buffer.from(label) }),
    });
    return new Api.messages.Messages({
      messages: [
        textMessage(11, withFriend, 'Order 5', {
          replyMarkup: new Api.ReplyInlineMarkup({
            rows: [new Api.KeyboardInlineButtonRow({ buttons: [button] })],
          }),
        }),
      ],
      topics: [],
      chats: [],
      users: [fixture.friend],
    });
  };
  await using held = await withKey({ writing: 'ask' }, bot);
  const press = { channel: 501, messageId: 11, row: 0, col: 0 };
  const id = await asked(held, '/clickButton', press);
  expect(held.keyStore.approvals()[0]).toMatchObject({
    fields: [
      { name: 'messageId', value: '11' },
      { name: 'button', value: 'Confirm' },
    ],
    messages: [{ id: 11, text: 'Order 5' }],
  });
  label = 'Delete everything';
  expect(
    JSON.parse((await held.send('/keys/decide', { id, allow: true }, app)).text),
  ).toMatchObject({ state: 'refused', code: 'BUTTON_CHANGED' });
  expect(held.effects()).toHaveLength(0);
  const again = await asked(held, '/clickButton', press);
  expect(
    JSON.parse((await held.send('/keys/decide', { id: again, allow: true }, app)).text),
  ).toMatchObject({ state: 'succeeded' });
  expect(held.effects()).toHaveLength(1);
  expect((await held.as('/clickButton', { ...press, col: 7 })).status).toBe(404);
});

test('a chat key writing to a personal contact outside the allowlist asks the owner once without changing the allowlist', async () => {
  await using held = await withKey({
    writing: 'ask',
    chats: ['@nina_example', '@sam_example'],
    maxWrites: 1,
  });
  const outsideId = await asked(held, '/sendMessage', {
    ...hello,
    channel: '@sam_example',
  });
  expect(held.keyStore.waiting()).toBe(1);
  expect(held.keyStore.approvals()[0]).toMatchObject({
    id: outsideId,
    outsideAllowlist: true,
    chat: { id: '502', username: 'sam_example' },
  });
  expect(
    (await held.send('/keys/decide', { id: outsideId, allow: true }, app)).status,
  ).toBe(200);
  expect(held.effects()).toHaveLength(1);
  // Allowlist stays unchanged on disk.
  expect(readFileSync(join(held.root, 'watch.json'), 'utf8')).not.toContain('502');
  const before = held.clients.main.requests.length;
  expect(
    codeOf(
      await held.as('/deleteMessages', { channel: 501, messageIds: [11], confirm: true }),
    ),
  ).toBe('KEY_LIMIT_REACHED');
  expect(held.clients.main.requests).toHaveLength(before);
});

test('a cancelled scheduled message is shown to the owner', async () => {
  await using held = await withKey({ writing: 'ask' }, (request) =>
    request instanceof Api.messages.GetScheduledHistory
      ? new Api.messages.Messages({
          messages: [
            textMessage(3, withFriend, 'Good morning'),
            textMessage(4, withFriend, 'Other'),
          ],
          topics: [],
          chats: [],
          users: [fixture.friend],
        })
      : telegram(request),
  );
  await asked(held, '/deleteScheduled', { channel: 501, messageIds: [3], confirm: true });
  expect(held.keyStore.approvals()[0]?.messages).toEqual([
    { id: 3, text: 'Good morning' },
  ]);
  expect(
    (await held.as('/deleteScheduled', { channel: 501, messageIds: [5], confirm: true }))
      .status,
  ).toBe(404);
});

test('the content of an ended request is in no file of the store', () => {
  const root = mkdtempSync(join(tmpdir(), 'stitchgram-keys-'));
  const path = join(root, 'access.sqlite');
  const time = { now: Date.now() };
  const store = new ChatKeyStore(path, () => time.now);
  const secret = 'Harbour gate opens at midnight';
  const onDisk = () =>
    ['', '-wal'].some(
      (suffix) =>
        existsSync(path + suffix) && readFileSync(path + suffix).includes(secret),
    );
  try {
    const { key } = store.issue(
      {
        name: 'Support',
        chats: null,
        writing: 'ask',
        durationMinutes: null,
        maxReads: null,
        maxWrites: null,
      },
      '42',
    );
    const ask = () =>
      store.ask(key.id, {
        operation: 'sendMessage',
        chat: { id: '501', title: 'Nina', username: null },
        input: { message: secret },
        fields: [{ name: 'message', value: secret }],
        messages: [],
        conversation: null,
      }).id;
    const ends: [string, (id: string) => void][] = [
      ['denied', (id) => store.decide(id, false)],
      [
        'finished',
        (id) => {
          store.decide(id, true);
          store.finish(id, { state: 'succeeded', code: null });
        },
      ],
      [
        'expired',
        () => {
          time.now += 61 * 60_000;
          store.sweep();
        },
      ],
      ['revoked', () => store.revoke(key.id)],
    ];
    for (const [name, end] of ends) {
      const id = ask();
      expect([name, onDisk()]).toEqual([name, true]);
      end(id);
      expect([name, onDisk()]).toEqual([name, false]);
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true });
  }
});

test('a key of another account is not given chats by the names of this one', async () => {
  await using held = await withKey();
  const { key } = issued.parse(
    JSON.parse(
      (
        await held.send(
          '/keys/issue',
          { name: 'Work', chats: ['@harbour_news'] },
          { 'x-stitchgram-account': 'work' },
        )
      ).text,
    ),
  );
  expect(
    codeOf(await held.send('/keys/update', { id: key.id, chats: ['@harbour_news'] })),
  ).toBe('ACCOUNT_CONFLICT');
  expect((await held.send('/keys/update', { id: key.id, name: 'Office' })).status).toBe(
    200,
  );
  expect(
    (
      await held.send(
        '/keys/update',
        { id: key.id, chats: ['@harbour_news'] },
        { 'x-stitchgram-account': 'work' },
      )
    ).text,
  ).toContain('"id":"-100700"');
});

test('the rules of the key are checked again when the owner allows', async () => {
  await using held = await withKey({
    writing: 'ask',
    chats: ['@nina_example', '@harbour_news'],
  });
  const id = await asked(held);
  expect(
    (await held.send('/keys/update', { id: held.key.id, chats: ['@harbour_news'] }))
      .status,
  ).toBe(200);
  const decided = await held.send('/keys/decide', { id, allow: true }, app);
  expect(JSON.parse(decided.text)).toMatchObject({
    state: 'refused',
    code: 'KEY_CHAT_CLOSED',
  });
  expect(held.effects()).toHaveLength(0);
});

test('one key cannot fill the list or read the request of another key', async () => {
  await using held = await withKey({ writing: 'ask' });
  const id = await asked(held);
  for (let index = 1; index < 20; index++) await asked(held);
  const full = await held.as('/sendMessage', hello);
  expect([full.status, codeOf(full)]).toEqual([409, 'APPROVALS_FULL']);
  const other = issued.parse(
    JSON.parse((await held.send('/keys/issue', { name: 'Other', chats: null })).text),
  );
  expect(
    (
      await held.send(
        '/key/approval',
        { id, waitSeconds: 0 },
        { authorization: `Bearer ${other.token}` },
      )
    ).status,
  ).toBe(404);
  held.time.now += 61 * 60_000;
  expect(held.keyStore.approvals()).toEqual([]);
  expect(
    JSON.parse((await held.as('/key/approval', { id, waitSeconds: 0 })).text),
  ).toMatchObject({ state: 'expired', code: 'APPROVAL_EXPIRED' });
});

test('a write that a stopped service had started stays unknown and is not sent again', () => {
  const path = `${environment.TMPDIR ?? '/tmp'}/stitchgram-keys-${crypto.randomUUID()}.sqlite`;
  const first = new ChatKeyStore(path);
  const { key } = first.issue(
    {
      name: 'Support',
      chats: null,
      writing: 'ask',
      durationMinutes: null,
      maxReads: null,
      maxWrites: null,
    },
    '42',
  );
  const { id } = first.ask(key.id, {
    operation: 'sendMessage',
    chat: { id: '501', title: 'Nina', username: null },
    input: { message: 'Hello' },
    fields: [],
    messages: [],
    conversation: null,
  });
  first.decide(id, true);
  first.close();
  const second = new ChatKeyStore(path);
  try {
    expect(second.own(key.id, id)).toEqual({
      id,
      state: 'unknown',
      code: 'PROCESS_INTERRUPTED',
      result: null,
    });
    expect(() => second.decide(id, true)).toThrow('already unknown');
  } finally {
    second.close();
    for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
  }
});

test('an MCP client sees only the tools that its key can call', async () => {
  const tools = async (held: Held, authorization: string) => {
    const { text } = await held.send(
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { authorization, 'mcp-protocol-version': '2025-11-25' },
    );
    return [...text.matchAll(/"name":"(\w+)","(?:title|description)/g)].map(
      ([, name]) => name,
    );
  };
  await using reader = await withKey();
  const reading = await tools(reader, `Bearer ${reader.token}`);
  expect(reading).toContain('getMessages');
  expect(reading).toContain('approval_key');
  for (const closed of [
    'sendMessage',
    'searchGlobal',
    'issue_key',
    'list_activity',
    'run_test',
  ])
    expect(reading).not.toContain(closed);
  await using writer = await withKey({ writing: 'ask' });
  expect(await tools(writer, `Bearer ${writer.token}`)).toContain('sendMessage');
  const operator = await tools(writer, 'Bearer fixture-owner');
  expect(operator).toContain('issue_key');
  expect(operator).toContain('sendMessages');
  expect(operator).toContain('approval_key');
  expect(operator).toContain('withdraw_key');
  expect(operator).not.toContain('decide_key');
  expect(operator).not.toContain('status_key');
});

test('operator sendMessage to a new personal contact creates one-shot approval and cannot self-approve', async () => {
  await using accounts = await twoAccounts({ answer: telegram });
  const origin = encodeClientOrigin({
    app: 'stitchgram',
    via: 'cli',
    harness: 'Antigravity',
    session: 'm5:base-3',
    conversation: 'conv-1',
    cwd: '/tmp/projects/base',
  });
  const asked = await accounts.send(
    '/sendMessage',
    {
      channel: '@sam_example',
      message: 'What is your rate for 200 USD?',
      purpose: 'Ask exchange rate',
    },
    { [clientOriginHeader]: origin },
  );
  expect([asked.status, codeOf(asked)]).toEqual([403, 'APPROVAL_REQUIRED']);
  const approvalId = z
    .string()
    .parse(refusal.parse(JSON.parse(asked.text)).error.details?.approvalId);
  expect(
    accounts.clients.main.requests.filter((r) => r instanceof Api.messages.SendMessage),
  ).toHaveLength(0);
  const waiting = accounts.keyStore.approvals();
  expect(waiting).toHaveLength(1);
  expect(waiting[0]).toMatchObject({
    id: approvalId,
    key: { id: 'operator' },
    account: String(fixture.me.id),
    caller: { agent: 'Antigravity', project: 'base', session: 'm5:base-3' },
    outsideAllowlist: true,
    chat: { id: '502', username: 'sam_example' },
    conversation: 'conv-1',
  });
  // Operator CLI/HTTP without the signed macOS app cannot self-approve on Darwin.
  if (process.platform === 'darwin') {
    const selfDecide = await accounts.send('/keys/decide', {
      id: approvalId,
      allow: true,
    });
    expect([selfDecide.status, codeOf(selfDecide)]).toEqual([403, 'OWNER_APP_REQUIRED']);
  }
  const wait = accounts.send('/key/approval', { id: approvalId, waitSeconds: 5 });
  const decided = await accounts.send(
    '/keys/decide',
    { id: approvalId, allow: true },
    app,
  );
  expect(decided.status).toBe(200);
  expect(JSON.parse(decided.text)).toMatchObject({ id: approvalId, state: 'succeeded' });
  expect(JSON.parse((await wait).text)).toMatchObject({
    id: approvalId,
    state: 'succeeded',
    result: { ok: true, messageId: expect.any(Number) },
  });
  expect(
    accounts.clients.main.requests.filter((r) => r instanceof Api.messages.SendMessage),
  ).toHaveLength(1);
  // Persistent allowlist was NOT modified: a second send still asks for approval.
  expect(readFileSync(join(accounts.root, 'watch.json'), 'utf8')).not.toContain('502');
  const second = await accounts.send('/sendMessage', {
    channel: '@sam_example',
    message: 'Second message',
  });
  expect([second.status, codeOf(second)]).toEqual([403, 'APPROVAL_REQUIRED']);
});

test('sendMessages batches 1..N recipients (same or different text) under one approval across accounts, with Deny and withdraw', async () => {
  await using accounts = await twoAccounts({ answer: telegram });
  // 1) Shared text to mixed recipients (new contact + allowlisted contact + channel) on main.
  const sameRes = await accounts.send('/sendMessages', {
    channels: ['@sam_example', '@nina_example', '@harbour_news'],
    message: 'Hello everyone, checking rates',
    purpose: 'Check rates in 3 chats',
  });
  expect([sameRes.status, codeOf(sameRes)]).toEqual([403, 'APPROVAL_REQUIRED']);
  const sameId = z
    .string()
    .parse(refusal.parse(JSON.parse(sameRes.text)).error.details?.approvalId);
  const queued = accounts.keyStore.approvals()[0];
  expect(queued).toMatchObject({
    id: sameId,
    operation: 'sendMessages',
    outsideAllowlist: true,
    items: [
      {
        chat: { id: '502', username: 'sam_example' },
        message: 'Hello everyone, checking rates',
        outsideAllowlist: true,
      },
      {
        chat: { id: '501', username: 'nina_example' },
        message: 'Hello everyone, checking rates',
        outsideAllowlist: false,
      },
      {
        chat: { id: '-100700', username: 'harbour_news' },
        message: 'Hello everyone, checking rates',
        outsideAllowlist: false,
      },
    ],
  });
  expect(
    accounts.clients.main.requests.filter((r) => r instanceof Api.messages.SendMessage),
  ).toHaveLength(0);
  const sameWait = accounts.send('/key/approval', { id: sameId, waitSeconds: 5 });
  expect(
    (await accounts.send('/keys/decide', { id: sameId, allow: true }, app)).status,
  ).toBe(200);
  const sameResult = JSON.parse((await sameWait).text);
  expect(sameResult).toMatchObject({
    id: sameId,
    state: 'succeeded',
    result: {
      ok: true,
      sent: 3,
      failed: 0,
      results: [
        { channel: '502', status: 'sent', messageId: expect.any(Number) },
        { channel: '501', status: 'sent', messageId: expect.any(Number) },
        { channel: '-100700', status: 'sent', messageId: expect.any(Number) },
      ],
    },
  });
  expect(readFileSync(join(accounts.root, 'watch.json'), 'utf8')).not.toContain('502');
  // 2) Different texts on the second account (`work`): routes strictly to `work`, zero calls to `main`.
  const mainBefore = accounts.clients.main.requests.filter(
    (r) => r instanceof Api.messages.SendMessage,
  ).length;
  const diffRes = await accounts.send(
    '/sendMessages',
    {
      items: [
        { channel: '@nina_example', message: 'Hi Nina from work' },
        { channel: '@sam_example', message: 'Hi Sam from work' },
      ],
      purpose: 'Follow up from work account',
    },
    { 'x-stitchgram-account': 'work' },
  );
  expect([diffRes.status, codeOf(diffRes)]).toEqual([403, 'APPROVAL_REQUIRED']);
  const diffId = z
    .string()
    .parse(refusal.parse(JSON.parse(diffRes.text)).error.details?.approvalId);
  expect(accounts.keyStore.approvals()[0]).toMatchObject({
    id: diffId,
    account: '43',
    items: [
      { chat: { id: '501' }, message: 'Hi Nina from work', outsideAllowlist: true },
      { chat: { id: '502' }, message: 'Hi Sam from work', outsideAllowlist: false },
    ],
  });
  expect(
    (await accounts.send('/keys/decide', { id: diffId, allow: true }, app)).status,
  ).toBe(200);
  const workSent = accounts.clients.work.requests.filter(
    (r): r is Api.messages.SendMessage => r instanceof Api.messages.SendMessage,
  );
  expect(workSent.map((r) => r.message)).toEqual([
    'Hi Nina from work',
    'Hi Sam from work',
  ]);
  expect(
    accounts.clients.main.requests.filter((r) => r instanceof Api.messages.SendMessage)
      .length,
  ).toBe(mainBefore);
  // 3) Deny sends nothing and erases items.
  const denyRes = await accounts.send('/sendMessages', {
    channels: ['@sam_example'],
    message: 'Do not send this',
  });
  const denyId = z
    .string()
    .parse(refusal.parse(JSON.parse(denyRes.text)).error.details?.approvalId);
  const denied = await accounts.send('/keys/decide', { id: denyId, allow: false }, app);
  expect(JSON.parse(denied.text)).toMatchObject({
    id: denyId,
    state: 'denied',
    code: 'OWNER_DENIED',
  });
  expect(JSON.parse(denied.text).items).toBeUndefined();
  expect(
    accounts.clients.main.requests.filter((r) => r instanceof Api.messages.SendMessage)
      .length,
  ).toBe(mainBefore);
  // 4) Withdraw cancels waiting operator batch.
  const wdRes = await accounts.send('/sendMessages', {
    channels: ['@nina_example'],
    message: 'Cancel me',
  });
  const wdId = z
    .string()
    .parse(refusal.parse(JSON.parse(wdRes.text)).error.details?.approvalId);
  expect((await accounts.send('/key/withdraw', { id: wdId })).status).toBe(200);
  expect(
    JSON.parse((await accounts.send('/key/approval', { id: wdId, waitSeconds: 0 })).text),
  ).toMatchObject({ state: 'withdrawn', code: 'WITHDRAWN' });
});

test('the answer has no phone numbers or file access data', async () => {
  const contact = new Api.MessageMediaContact({
    phoneNumber: '15550123',
    firstName: 'Sam',
    lastName: '',
    vcard: 'BEGIN:VCARD 15550123',
    userId: bigInt(502),
  });
  await using accounts = await twoAccounts({
    answer: (request) =>
      request instanceof Api.messages.GetMessages
        ? new Api.messages.Messages({
            messages: [textMessage(11, withFriend, 'Contact', { media: contact })],
            topics: [],
            chats: [],
            users: [fixture.friend],
          })
        : undefined,
  });
  const { token } = issued.parse(
    JSON.parse(
      (await accounts.send('/keys/issue', { name: 'Reader', chats: [501] })).text,
    ),
  );
  const read = await accounts.send(
    '/getMessages',
    { channel: 501, messageIds: [11], raw: true },
    { authorization: `Bearer ${token}` },
  );
  expect([
    read.status,
    read.text.includes('15550123'),
    read.text.includes('accessHash'),
  ]).toEqual([200, false, false]);
  expect(
    (await accounts.send('/getMessages', { channel: 501, messageIds: [11], raw: true }))
      .text,
  ).toContain('15550123');
});

test('the SDK and the CLI carry a key from the refusal to the result of the approved write', async () => {
  await using held = await withKey({ writing: 'ask' });
  const { account, key } = createStitchGramKeyClient({
    baseUrl: 'http://localhost',
    token: held.token,
    fetch: (url, init) => Promise.resolve(held.fetch(new Request(url, init))),
  });
  const error = await account.sendMessage(hello).then(
    () => null,
    (cause: unknown) => cause,
  );
  if (!(error instanceof StitchGramError) || !error.approvalId)
    throw new Error('the refusal has no request ID', { cause: error });
  expect([error.code, error.status]).toEqual(['APPROVAL_REQUIRED', 403]);

  const home = mkdtempSync(join(tmpdir(), 'stitchgram-key-cli-'));
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: held.fetch });
  try {
    profileStore(join(home, '.config/stitchgram/profiles')).write('holder', {
      url: server.url.origin,
      token: held.token,
      timeoutMs: 5000,
    });
    const cli = async (...args: string[]) => {
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, '../cli/index.ts'),
          ...args,
          '--profile',
          'holder',
          '--json',
        ],
        {
          env: { ...environment, HOME: home },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 15_000,
        },
      );
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, text: stdout + stderr };
    };
    const [refused, foreign] = await Promise.all([
      cli('sendMessage', '--channel', '@nina_example', '--message', 'Again'),
      cli('iterMessages', '--channel', '@sam_example'),
    ]);
    expect([
      refused.code === 0,
      refused.text.includes('APPROVAL_REQUIRED'),
      refused.text.includes('approvalId'),
    ]).toEqual([false, true, true]);
    expect([foreign.code === 0, foreign.text.includes('KEY_CHAT_CLOSED')]).toEqual([
      false,
      true,
    ]);

    await held.send('/keys/decide', { id: error.approvalId, allow: true }, app);
    expect(await key.approval({ id: error.approvalId })).toMatchObject({
      state: 'succeeded',
      result: { ok: true },
    });
    const answer = await cli(
      'approval_key',
      '--id',
      error.approvalId,
      '--waitSeconds',
      '0',
    );
    expect([answer.code, JSON.parse(answer.text).state]).toEqual([0, 'succeeded']);
    expect(held.effects()).toHaveLength(1);
  } finally {
    server.stop(true);
    rmSync(home, { recursive: true });
  }
}, 20_000);
