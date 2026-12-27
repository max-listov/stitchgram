import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { telegramInputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import {
  fixture,
  inChannel,
  inGroup,
  offlineClient,
  textMessage,
  withFriend,
} from '../testing/fixture-client';
import { messageActionService } from './message-actions';
import { mutationService } from './mutation';
import { publicationService } from './publication';
import { scheduleSeconds, sendService } from './send';

const folder = mkdtempSync(join(tmpdir(), 'stitchgram-send-'));
afterAll(() => rmSync(folder, { recursive: true }));
const later = new Date(Math.ceil(Date.now() / 1000) * 1000 + 3_600_000).toISOString();

test('a message carries its reply, topic, silence and schedule', async () => {
  await using offline = offlineClient();
  const send = (input: object) =>
    sendService(offline.client).sendMessage(
      telegramInputs.sendMessage.parse({
        channel: 'harbour_news',
        message: '<b>hi</b>',
        ...input,
      }),
    );
  expect(
    await send({
      replyTo: 4,
      topicId: 2,
      silent: true,
      scheduleAt: later,
      linkPreview: false,
    }),
  ).toEqual({ ok: true, messageId: 9, scheduledFor: later });
  const request = offline.last();
  if (!(request instanceof Api.messages.SendMessage)) throw new Error('wrong request');
  expect(request).toMatchObject({
    message: 'hi',
    silent: true,
    noWebpage: true,
    scheduleDate: Date.parse(later) / 1000,
  });
  expect(request.replyTo).toMatchObject({ replyToMsgId: 4, topMsgId: 2 });

  expect(await send({})).toEqual({ ok: true, messageId: 9 });
  const plain = offline.last();
  if (!(plain instanceof Api.messages.SendMessage)) throw new Error('wrong request');
  expect(plain.silent).toBeFalsy();
  expect(plain.scheduleDate).toBeUndefined();
  expect(plain.replyTo).toBeUndefined();
});

test('a comment names the group that has it, because its ID means another message in the channel', async () => {
  await using offline = offlineClient((request) => {
    if (request instanceof Api.messages.GetDiscussionMessage)
      return new Api.messages.DiscussionMessage({
        messages: [textMessage(40, inGroup)],
        chats: [fixture.group],
        users: [],
        unreadCount: 0,
      });
    if (request instanceof Api.messages.SendMessage)
      return new Api.Updates({
        updates: [
          new Api.UpdateMessageID({ id: 41, randomId: bigInt(String(request.randomId)) }),
          new Api.UpdateNewChannelMessage({
            message: textMessage(41, inGroup),
            pts: 1,
            ptsCount: 1,
          }),
        ],
        users: [],
        chats: [fixture.group],
        date: 0,
        seq: 0,
      });
    return undefined;
  });
  expect(
    await sendService(offline.client).sendMessage(
      telegramInputs.sendMessage.parse({
        channel: 'harbour_news',
        message: 'Nice',
        commentOn: 12,
      }),
    ),
  ).toEqual({ ok: true, messageId: 41, chatId: '-100701' });
});

test('a time in the past is refused, because Telegram would send at once', async () => {
  const now = Date.parse('2030-01-01T00:00:00Z');
  expect(scheduleSeconds(undefined, now)).toBeUndefined();
  expect(scheduleSeconds('2030-01-01T04:01:00+04:00', now)).toBe(now / 1000 + 60);
  for (const past of ['2029-12-31T23:59:00Z', '2030-01-01T00:00:05Z'])
    expect(() => scheduleSeconds(past, now)).toThrow('at least 10 seconds ahead');
  await using offline = offlineClient();
  await expect(
    sendService(offline.client).sendMessage(
      telegramInputs.sendMessage.parse({
        channel: 'harbour_news',
        message: 'x',
        scheduleAt: '2020-01-01T00:00:00Z',
      }),
    ),
  ).rejects.toMatchObject({ code: 'REQUEST_REFUSED' });
  expect(offline.requests).toEqual([]);
});

test('a poll and a quiz reach Telegram with their options', async () => {
  await using offline = offlineClient();
  const poll = async (input: object) => {
    await sendService(offline.client).sendPoll(
      telegramInputs.sendPoll.parse({
        channel: 'harbour_news',
        question: 'Tea?',
        options: ['Yes', 'No'],
        ...input,
      }),
    );
    const request = offline.last();
    if (
      !(request instanceof Api.messages.SendMedia) ||
      !(request.media instanceof Api.InputMediaPoll)
    )
      throw new Error('wrong request');
    return request.media;
  };
  const usual = await poll({});
  expect(usual.poll.answers).toHaveLength(2);
  expect(usual.poll.publicVoters).toBeFalsy();
  expect(usual.poll.quiz).toBeFalsy();
  const open = await poll({ anonymous: false, multipleChoice: true });
  expect(open.poll).toMatchObject({ publicVoters: true, multipleChoice: true });
  const quiz = await poll({ correctOption: 1 });
  expect(quiz.poll.quiz).toBe(true);
  expect(quiz.correctAnswers).toHaveLength(1);
  const accepts = (input: object) =>
    telegramInputs.sendPoll.safeParse({
      channel: 'x',
      question: 'q',
      options: ['a', 'b'],
      ...input,
    }).success;
  expect(accepts({ correctOption: 2 })).toBe(false);
  expect(accepts({ correctOption: 0, multipleChoice: true })).toBe(false);
  expect(accepts({ options: ['a'] })).toBe(false);
});

test('every operation that a person can see keeps the recipient list; a draft reaches nobody', async () => {
  await using offline = offlineClient();
  const file = join(folder, 'note.txt');
  writeFileSync(file, 'note');
  const to = { channel: 'sam_example' };
  const send = sendService(offline.client);
  const act = messageActionService(offline.client);
  const mutate = mutationService(offline.client);
  for (const refused of [
    () => send.sendMessage(telegramInputs.sendMessage.parse({ ...to, message: 'x' })),
    () => send.sendFile(telegramInputs.sendFile.parse({ ...to, file })),
    () => send.sendAlbum(telegramInputs.sendAlbum.parse({ ...to, files: [file] })),
    () =>
      send.sendPoll(
        telegramInputs.sendPoll.parse({ ...to, question: 'q', options: ['a', 'b'] }),
      ),
    () => act.react(telegramInputs.react.parse({ ...to, messageId: 1, emoji: '👍' })),
    () => act.pinMessage(telegramInputs.pinMessage.parse({ ...to, messageId: 1 })),
    () =>
      mutate.editMessage(
        telegramInputs.editMessage.parse({ ...to, messageId: 1, text: 'x' }),
      ),
    () =>
      mutate.clickButton(
        telegramInputs.clickButton.parse({ ...to, messageId: 1, index: 0 }),
      ),
    () =>
      mutate.forwardMessages(
        telegramInputs.forwardMessages.parse({
          from: 'harbour_news',
          to: to.channel,
          messageIds: [1],
          confirm: true,
        }),
      ),
  ])
    await expect(refused()).rejects.toMatchObject({ status: 403 });
  expect(offline.requests).toEqual([]);
  expect(
    await send.saveDraft(telegramInputs.saveDraft.parse({ ...to, message: 'later' })),
  ).toEqual({ ok: true });
  expect(offline.last()).toBeInstanceOf(Api.messages.SaveDraft);
});

test('a message ID from another chat changes nothing outside channels', async () => {
  await using offline = offlineClient((request) => {
    if (request instanceof Api.messages.GetMessages)
      return new Api.messages.Messages({
        messages: [
          textMessage(7, withFriend),
          textMessage(8, new Api.PeerUser({ userId: fixture.stranger.id })),
        ],
        topics: [],
        chats: [],
        users: [fixture.friend, fixture.stranger],
      });
    return undefined;
  });
  const mutate = mutationService(offline.client);
  const act = messageActionService(offline.client);
  const send = sendService(offline.client);
  const post = join(folder, 'post');
  mkdirSync(post);
  writeFileSync(
    join(post, 'meta.json'),
    JSON.stringify({ title: 'Post', text: 'x', media: [] }),
  );
  const file = join(folder, 'foreign.txt');
  writeFileSync(file, 'note');
  const nina = { channel: 'nina_example' };
  const effects = () =>
    offline.requests.filter((request) => !(request instanceof Api.messages.GetMessages));
  for (const refused of [
    () =>
      mutate.deleteMessages(
        telegramInputs.deleteMessages.parse({
          channel: 'nina_example',
          messageIds: [7, 8],
          confirm: true,
        }),
      ),
    () =>
      mutate.forwardMessages(
        telegramInputs.forwardMessages.parse({
          from: 'nina_example',
          to: 'harbour_news',
          messageIds: [8],
          confirm: true,
        }),
      ),
    () =>
      act.pinMessage(
        telegramInputs.pinMessage.parse({ channel: 'nina_example', messageId: 8 }),
      ),
    () =>
      act.react(
        telegramInputs.react.parse({
          channel: 'nina_example',
          messageId: 8,
          emoji: '👍',
        }),
      ),
    () =>
      mutate.editMessage(
        telegramInputs.editMessage.parse({ ...nina, messageId: 8, text: 'x' }),
      ),
    () =>
      send.saveDraft(
        telegramInputs.saveDraft.parse({ ...nina, message: 'x', replyTo: 8 }),
      ),
    () =>
      publicationService(offline.client).editFolder(
        telegramInputs.editFolder.parse({ ...nina, dir: post, messageId: 8 }),
      ),
    ...[{ replyTo: 8 }, { topicId: 8 }, { replyTo: 7, topicId: 8 }].flatMap((place) => [
      () =>
        send.sendMessage(
          telegramInputs.sendMessage.parse({ ...nina, message: 'x', ...place }),
        ),
      () =>
        send.sendPoll(
          telegramInputs.sendPoll.parse({
            ...nina,
            question: 'q',
            options: ['a', 'b'],
            ...place,
          }),
        ),
      () => send.sendFile(telegramInputs.sendFile.parse({ ...nina, file, ...place })),
      () =>
        send.sendAlbum(
          telegramInputs.sendAlbum.parse({ ...nina, files: [file], ...place }),
        ),
    ]),
  ])
    await expect(refused()).rejects.toMatchObject({
      code: 'REQUEST_REFUSED',
      status: 404,
    });
  expect(effects()).toEqual([]);
  await act.pinMessage(
    telegramInputs.pinMessage.parse({
      channel: 'nina_example',
      messageId: 7,
      pinned: false,
    }),
  );
  expect(effects()).toHaveLength(1);
  expect(effects()[0]).toMatchObject({ id: 7, unpin: true });
  // Channels number their own messages, so no lookup is needed.
  const before = offline.requests.length;
  await act.react(
    telegramInputs.react.parse({ channel: 'harbour_news', messageId: 8, emoji: null }),
  );
  expect(offline.requests.length).toBe(before + 1);
  expect(offline.last()).toMatchObject({ msgId: 8, reaction: [] });
});

test('reading marks follow the kind of chat', async () => {
  await using offline = offlineClient((request) =>
    request instanceof Api.messages.ReadHistory
      ? new Api.messages.AffectedMessages({ pts: 1, ptsCount: 1 })
      : true,
  );
  const read = (input: object) =>
    messageActionService(offline.client).markRead(telegramInputs.markRead.parse(input));
  await read({ channel: 'harbour_news', untilId: 12 });
  expect(offline.last()).toBeInstanceOf(Api.channels.ReadHistory);
  expect(offline.last()).toMatchObject({ maxId: 12 });
  await read({ channel: 'nina_example' });
  expect(offline.last()).toBeInstanceOf(Api.messages.ReadHistory);
  expect(offline.last()).toMatchObject({ maxId: 0 });
  await read({ channel: '-100701', topicId: 3, untilId: 40 });
  expect(offline.last()).toBeInstanceOf(Api.messages.ReadDiscussion);
  expect(offline.last()).toMatchObject({ msgId: 3, readMaxId: 40 });
  expect(telegramInputs.markRead.safeParse({ channel: 'x', topicId: 3 }).success).toBe(
    false,
  );
});

test('scheduled messages are listed and cancelled apart from the history', async () => {
  await using offline = offlineClient((request) =>
    request instanceof Api.messages.GetScheduledHistory
      ? new Api.messages.Messages({
          messages: [textMessage(3, inChannel, 'soon')],
          topics: [],
          chats: [fixture.channel],
          users: [],
        })
      : undefined,
  );
  const send = sendService(offline.client);
  const { messages } = await send.listScheduled({
    channel: 'harbour_news',
    raw: false,
  });
  expect(messages.map(({ id, text }) => [id, text])).toEqual([[3, 'soon']]);
  await send.deleteScheduled({ channel: 'harbour_news', messageIds: [3], confirm: true });
  expect(offline.last()).toBeInstanceOf(Api.messages.DeleteScheduledMessages);
  expect(
    telegramInputs.deleteScheduled.safeParse({ channel: 'x', messageIds: [3] }).success,
  ).toBe(false);
});
