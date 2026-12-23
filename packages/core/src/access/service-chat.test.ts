import { expect, test } from 'bun:test';
import { Api } from 'teleproto';
import { z } from 'zod';
import { twoAccounts } from '../testing/fixture-accounts';
import { fixture, textMessage, withFriend } from '../testing/fixture-client';

const withCodes = new Api.PeerUser({ userId: fixture.codes.id });
const CODE = 'Login code: 24680';
const settings = new Api.PeerNotifySettings({});
const dialog = (peer: Api.TypePeer, topMessage: number) =>
  new Api.Dialog({
    peer,
    topMessage,
    readInboxMaxId: 0,
    readOutboxMaxId: 0,
    unreadCount: 1,
    unreadMentionsCount: 0,
    unreadReactionsCount: 0,
    unreadPollVotesCount: 0,
    notifySettings: settings,
  });
const messages = () => [
  textMessage(13, withCodes, CODE),
  textMessage(11, withFriend, 'See you at ten'),
];
const users = [fixture.codes, fixture.friend];
const telegram = (request: Api.AnyRequest) => {
  if (request instanceof Api.messages.GetDialogs)
    return new Api.messages.Dialogs({
      dialogs: [dialog(withCodes, 13), dialog(withFriend, 11)],
      messages: messages(),
      topics: [],
      chats: [],
      users,
    });
  if (request instanceof Api.messages.SearchGlobal)
    return new Api.messages.MessagesSlice({
      count: 2,
      messages: messages(),
      topics: [],
      chats: [],
      users,
    });
  if (request instanceof Api.messages.GetMessages)
    return new Api.messages.Messages({
      messages: messages(),
      topics: [],
      chats: [],
      users,
    });
  return undefined;
};
const refusal = z.object({ error: z.object({ code: z.string() }) });

test('the operator key does not read the chat with sign-in codes under any operation', async () => {
  await using accounts = await twoAccounts({ answer: telegram });
  for (const [path, body] of [
    ['/getMessages', { channel: 777000, messageIds: [13] }],
    ['/iterMessages', { channel: '777000', limit: 5 }],
    ['/getChat', { channel: '777000' }],
    ['/waitForMessage', { channel: '777000', timeoutSeconds: 1 }],
    ['/forwardMessages', { from: '777000', to: 'me', messageIds: [13], confirm: true }],
    ['/readApi', { method: 'messages.getHistory', params: { peer: 777000, limit: 5 } }],
  ] as const) {
    const { status, text } = await accounts.send(path, body);
    expect([path, status, refusal.safeParse(JSON.parse(text)).data?.error.code]).toEqual([
      path,
      403,
      'SERVICE_CHAT_CLOSED',
    ]);
    expect(text).not.toContain('24680');
  }
});

test('lists, searches and raw answers leave its messages out and keep the others', async () => {
  await using accounts = await twoAccounts({ answer: telegram });
  for (const [path, body] of [
    ['/iterDialogs', { limit: 1 }],
    ['/unreadDialogs', { limit: 1 }],
    ['/searchGlobal', { query: 'code', limit: 5 }],
    ['/readApi', { method: 'messages.getMessages', params: { id: [13, 11] } }],
    [
      '/readApi',
      {
        method: 'messages.searchGlobal',
        params: { q: 'code', filter: { _: 'inputMessagesFilterEmpty' }, limit: 5 },
      },
    ],
    ['/readApi', { method: 'messages.getDialogs', params: { limit: 5 } }],
  ] as const) {
    const { status, text } = await accounts.send(path, body);
    expect([
      path,
      status,
      text.includes('24680'),
      /"(id|chatId|userId)":"777000","(name|title|text)/.test(text),
      /Nina|See you at ten/.test(text),
    ]).toEqual([path, 200, false, false, true]);
  }
  // A total of two would tell that a guessed code is right.
  expect(
    JSON.parse((await accounts.send('/searchGlobal', { query: '24680', limit: 5 })).text),
  ).toMatchObject({ total: 1, returned: 1 });
  const raw = await accounts.send('/readApi', {
    method: 'messages.searchGlobal',
    params: { q: '24680', filter: { _: 'inputMessagesFilterEmpty' }, limit: 5 },
  });
  expect(raw.text).toContain('"count":1');
});
