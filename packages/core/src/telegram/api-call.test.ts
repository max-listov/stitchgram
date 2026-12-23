import { expect, test } from 'bun:test';
import { telegramInputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import {
  fixture,
  inChannel,
  offlineClient,
  textMessage,
} from '../testing/fixture-client';
import { apiResult, callTelegramApi } from './api-call';

test('a read resolves its peers by name and fills its cursors', async () => {
  await using offline = offlineClient(
    () =>
      new Api.messages.Messages({
        messages: [textMessage(5, inChannel)],
        topics: [],
        chats: [fixture.channel],
        users: [fixture.me],
      }),
  );
  const result = await callTelegramApi(offline.client, 'read', 'messages.GetHistory', {
    peer: '@harbour_news',
    limit: 2,
  });
  const request = offline.last();
  if (!(request instanceof Api.messages.GetHistory)) throw new Error('wrong request');
  expect(request.limit).toBe(2);
  expect(request.offsetId).toBe(0);
  expect(String(request.hash)).toBe('0');
  expect(request.peer).toBe(fixture.channel);
  expect(result).toMatchObject({
    _: 'messages.Messages',
    messages: [{ _: 'Message', id: 5, message: 'text' }],
  });
  const text = JSON.stringify(result);
  for (const secret of ['accessHash', '15550100', 'className'])
    expect(text).not.toContain(secret);
});

test('a closed or misplaced method is refused before Telegram sees it', async () => {
  await using offline = offlineClient();
  const call = (access: 'read' | 'write', method: string) =>
    callTelegramApi(offline.client, access, method, {});
  for (const method of [
    'auth.LogOut',
    'messages.GetBotCallbackAnswer',
    'messages.NoSuchMethod',
    'InputPeerSelf',
    'constructor',
  ])
    for (const access of ['read', 'write'] as const)
      await expect(call(access, method)).rejects.toMatchObject({
        status: 403,
        message: `${method} is not available`,
      });
  await expect(call('read', 'messages.SendVote')).rejects.toThrow('use callApi');
  await expect(call('write', 'messages.GetHistory')).rejects.toThrow('use readApi');
  expect(offline.requests).toEqual([]);
  expect(telegramInputs.callApi.safeParse({ method: 'messages.SendVote' }).success).toBe(
    false,
  );
  expect(
    telegramInputs.callApi.safeParse({ method: 'messages.SendVote', confirm: true })
      .success,
  ).toBe(true);
});

test('a write checks every person in it, also inside nested objects', async () => {
  await using offline = offlineClient();
  const send = (params: Record<string, never> | object) =>
    callTelegramApi(offline.client, 'write', 'messages.SendMessage', {
      message: 'hello',
      ...params,
    });
  await send({ peer: 'nina_example' });
  expect(offline.requests).toHaveLength(1);
  for (const refused of [
    { peer: 'sam_example' },
    { peer: 502 },
    { peer: 'harbour_news', sendAs: 'sam_example' },
    {
      peer: 'harbour_news',
      replyTo: {
        _: 'InputReplyToMessage',
        replyToMsgId: 1,
        replyToPeerId: 'sam_example',
      },
    },
  ])
    await expect(send(refused)).rejects.toMatchObject({ status: 403 });
  const ready = { _: 'InputPeerUser', userId: '502', accessHash: '1' };
  await expect(send({ peer: ready })).rejects.toThrow('must be a name or a numeric ID');
  await expect(
    send({
      peer: 'harbour_news',
      replyTo: { _: 'InputReplyToMessage', replyToMsgId: 1, replyToPeerId: ready },
    }),
  ).rejects.toThrow('must be a name or a numeric ID');
  expect(offline.requests).toHaveLength(1);
});

test("the names of Telegram's own documentation work, and closed fields stay closed in that spelling", async () => {
  await using offline = offlineClient();
  const send = (params: object) =>
    callTelegramApi(offline.client, 'write', 'messages.sendMessage', {
      peer: 'harbour_news',
      message: 'x',
      ...params,
    });
  await send({
    no_webpage: true,
    reply_to: { _: 'inputReplyToMessage', reply_to_msg_id: 4 },
  });
  const request = offline.last();
  if (!(request instanceof Api.messages.SendMessage)) throw new Error('wrong request');
  expect(request).toMatchObject({
    noWebpage: true,
    replyTo: { className: 'InputReplyToMessage', replyToMsgId: 4 },
  });
  for (const field of [
    'allow_paid_stars',
    'random_id',
    'suggested_post',
    'reply_markup',
    'quick_reply_shortcut',
  ])
    await expect(send({ [field]: 1 })).rejects.toThrow('is not an accepted field');
  await expect(
    send({
      reply_to: {
        _: 'inputReplyToMessage',
        reply_to_msg_id: 4,
        reply_to_peer_id: 'sam_example',
      },
    }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(send({ sendAs: 'harbour_news', send_as: 'sam_example' })).rejects.toThrow(
    'params.sendAs is given twice',
  );
  await expect(send({ colour: 1 })).rejects.toThrow('known: noWebpage');
  await expect(
    callTelegramApi(offline.client, 'write', 'auth.logOut', {}),
  ).rejects.toMatchObject({ status: 403 });
  expect(offline.requests).toHaveLength(1);
});

test('arguments are checked against the schema', async () => {
  await using offline = offlineClient();
  const vote = (params: object) =>
    callTelegramApi(offline.client, 'write', 'messages.SendVote', {
      peer: 'harbour_news',
      ...params,
    });
  for (const [params, problem] of [
    [{ options: [] }, 'params.msgId is required'],
    [{ msgId: '1', options: [] }, 'params.msgId must be a whole number'],
    [{ msgId: 1, options: 'MA==' }, 'params.options must be a list'],
    [{ msgId: 1, options: ['not base64'] }, 'params.options must be base64'],
    [{ msgId: 1, options: [], extra: 1 }, 'params.extra is not an accepted field'],
  ] as const)
    await expect(vote(params)).rejects.toThrow(problem);
  const send = (params: object) =>
    callTelegramApi(offline.client, 'write', 'messages.SendMessage', {
      peer: 'harbour_news',
      message: 'x',
      ...params,
    });
  for (const field of ['allowPaidStars', 'randomId', 'suggestedPost', 'replyMarkup'])
    await expect(send({ [field]: 1 })).rejects.toThrow(
      `params.${field} is not an accepted field`,
    );
  await expect(send({ replyTo: { _: 'messages.GetHistory' } })).rejects.toThrow(
    'accepts only InputReplyTo types',
  );
  expect(offline.requests).toEqual([]);

  await vote({ msgId: 3, options: ['MA=='] });
  const request = offline.last();
  if (!(request instanceof Api.messages.SendVote)) throw new Error('wrong request');
  expect(request.options).toEqual([Buffer.from('0')]);
  await callTelegramApi(offline.client, 'write', 'account.UpdateNotifySettings', {
    peer: 'sam_example',
    settings: { _: 'InputPeerNotifySettings', muteUntil: 0 },
  });
  expect(offline.last()).toBeInstanceOf(Api.account.UpdateNotifySettings);
});

test('results lose keys, phone numbers and invite links, and stay bounded', () => {
  const invite = new Api.ChatInviteExported({
    link: 'https://t.me/+secret',
    adminId: bigInt(1),
    date: 1,
  });
  expect(
    apiResult({
      className: 'Holder',
      invite,
      bytes: Buffer.from('hi'),
      long: 5n,
      nested: [{ accessHash: 1, phone: '1', id: 2 }],
    }),
  ).toEqual({
    _: 'Holder',
    invite: { _: 'ChatInviteExported', adminId: '1', date: 1 },
    bytes: 'aGk=',
    long: '5',
    nested: [{ id: 2 }],
  });
  expect(apiResult(true)).toBe(true);
  expect(apiResult(undefined)).toBeNull();
  expect(apiResult('x'.repeat(1_000_001))).toEqual({
    tooLarge: true,
    characters: 1_000_003,
  });
});
