import { expect, test } from 'bun:test';
import { messageSchema } from '@stitchgram/shared';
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
import { chatMessagesJson, foundMessagesJson, messageJson } from './messages';

function forumMessage() {
  return new Api.Message({
    id: 12,
    date: 1_700_000_000,
    peerId: new Api.PeerChannel({ channelId: bigInt(123) }),
    message: 'Release ready',
    entities: [new Api.MessageEntityBold({ offset: 0, length: 7 })],
  });
}

test('forum SDK messages preserve unavailable counters, content and raw evidence', () => {
  const message = forumMessage();
  const projected = messageJson(message);
  expect(projected.views).toBe(message.views);
  expect(projected.forwards).toBe(message.forwards);
  expect(projected.views).not.toBe(0);
  expect(projected.forwards).not.toBe(0);
  expect(projected.text).toBe('Release ready');
  expect(projected.entities).toMatchObject([{ offset: 0, length: 7 }]);
  expect(projected.raw).toBeUndefined();
  expect(messageJson(message, undefined, true).raw?.message).toBe(projected.text);
});

test('measured zero and positive counters remain numbers', () => {
  const message = forumMessage();
  message.views = 0;
  message.forwards = 3;
  expect(messageJson(message)).toMatchObject({ views: 0, forwards: 3 });
});

test('null or absent counters are accepted without coercing malformed values', () => {
  const projected = messageJson(forumMessage());
  for (const value of [null, undefined, 0, 4]) {
    expect(messageSchema.parse({ ...projected, views: value }).views).toBe(value);
  }
  for (const value of ['0', -1, 1.5, {}, NaN]) {
    const result = messageSchema.safeParse({ ...projected, views: value });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['views']);
  }
});

const by = (user: Api.User) => new Api.PeerUser({ userId: user.id });
const nina = {
  id: '501',
  name: 'Nina Example',
  username: 'nina_example',
  kind: 'person',
} as const;
const sam = {
  id: '502',
  name: 'Sam',
  username: 'sam_example',
  kind: 'person',
} as const;
const harbourChat = {
  id: '-100701',
  name: 'Harbour Chat',
  username: null,
  kind: 'group',
} as const;
const inTopic = (topicId: number, answers?: number) =>
  new Api.MessageReplyHeader(
    answers === undefined
      ? { forumTopic: true, replyToMsgId: topicId }
      : { forumTopic: true, replyToTopId: topicId, replyToMsgId: answers },
  );
const answerWith = (request: Api.AnyRequest, messages: Api.TypeMessage[]) => {
  if (request instanceof Api.channels.GetMessages)
    return new Api.messages.Messages({
      messages,
      topics: [],
      chats: [fixture.group],
      users: [fixture.friend, fixture.stranger],
    });
  if (request instanceof Api.messages.GetForumTopicsByID)
    return new Api.messages.ForumTopics({
      count: 1,
      topics: [
        new Api.ForumTopic({
          id: 5,
          date: 0,
          peer: inGroup,
          title: 'Repairs',
          iconColor: 0,
          topMessage: 30,
          readInboxMaxId: 0,
          readOutboxMaxId: 0,
          unreadCount: 0,
          unreadMentionsCount: 0,
          unreadReactionsCount: 0,
          unreadPollVotesCount: 0,
          fromId: by(fixture.friend),
          notifySettings: new Api.PeerNotifySettings({}),
        }),
      ],
      messages: [],
      chats: [],
      users: [],
      pts: 0,
    });
  return undefined;
};

test('a page says who wrote each message, in which topic and to whom', async () => {
  const people = new Map([
    ['501', fixture.friend],
    ['502', fixture.stranger],
  ]);
  const message = (id: number, user: Api.User, replyTo?: Api.MessageReplyHeader) =>
    textMessage(id, inGroup, 'text', { fromId: by(user), replyTo, _entities: people });
  await using offline = offlineClient((request) =>
    answerWith(request, [
      textMessage(12, inGroup, 'early', { fromId: by(fixture.friend) }),
    ]),
  );
  const page = await chatMessagesJson(offline.client, fixture.group, [
    message(30, fixture.friend, inTopic(5)),
    message(31, fixture.stranger, inTopic(5, 30)),
    message(32, fixture.stranger, inTopic(5, 12)),
    message(33, fixture.friend, inTopic(5, 13)),
    message(34, fixture.friend),
  ]);
  const topic = { id: 5, title: 'Repairs' };
  expect(page.map(({ author, topic, replyTo }) => ({ author, topic, replyTo }))).toEqual([
    { author: nina, topic, replyTo: null },
    { author: sam, topic, replyTo: { messageId: 30, author: nina } },
    { author: sam, topic, replyTo: { messageId: 12, author: nina } },
    { author: nina, topic, replyTo: { messageId: 13, author: null } },
    { author: nina, topic: { id: 1, title: null }, replyTo: null },
  ]);
  // One request for the messages and one for the topics, whatever the length of the page.
  expect(offline.requests.map(({ className }) => className).sort()).toEqual([
    'channels.GetMessages',
    'messages.GetForumTopicsByID',
  ]);
});

test('the chat itself, the account and a hidden account are named as such', async () => {
  await using offline = offlineClient();
  const [post] = await chatMessagesJson(offline.client, fixture.channel, [
    textMessage(1, inChannel, 'news', {
      post: true,
      postAuthor: 'Editor',
      fwdFrom: new Api.MessageFwdHeader({ date: 0, fromName: 'Hidden Person' }),
    }),
  ]);
  expect(post).toMatchObject({
    author: { id: '-100700', name: 'Harbour News', kind: 'channel', signature: 'Editor' },
    topic: null,
    forwardedFrom: { id: null, name: 'Hidden Person' },
  });
  const [anonymous] = await chatMessagesJson(offline.client, fixture.group, [
    textMessage(2, inGroup),
  ]);
  expect(anonymous?.author).toEqual(harbourChat);
  const own = await chatMessagesJson(offline.client, fixture.friend, [
    textMessage(3, withFriend, 'mine', { out: true }),
    textMessage(4, withFriend, 'hers'),
  ]);
  expect(own.map(({ author }) => author.id)).toEqual(['42', '501']);
});

test('a sender that Telegram did not describe keeps the ID and has no invented name', () => {
  const unknown = messageJson(
    textMessage(1, inGroup, 'a', { fromId: by(fixture.friend) }),
  );
  expect(unknown.author).toEqual({ id: '501', name: null, username: null, kind: null });
});

test('a refused lookup leaves nulls and does not lose the page', async () => {
  await using offline = offlineClient(() => {
    throw new Error('refused');
  });
  const page = await chatMessagesJson(offline.client, fixture.group, [
    textMessage(32, inGroup, 'still here', { replyTo: inTopic(5, 12) }),
  ]);
  expect(page).toMatchObject([
    {
      text: 'still here',
      topic: { id: 5, title: null },
      replyTo: { messageId: 12, author: null },
    },
  ]);
});

test('an answer to another chat names that chat and is not looked up in this one', async () => {
  await using offline = offlineClient();
  const [message] = await chatMessagesJson(offline.client, fixture.friend, [
    textMessage(5, withFriend, 'see', {
      replyTo: new Api.MessageReplyHeader({ replyToMsgId: 9, replyToPeerId: inChannel }),
    }),
  ]);
  expect(message?.replyTo).toEqual({ messageId: 9, chatId: '-100700', author: null });
  expect(offline.requests).toEqual([]);
});

test('a service message says what happened', () => {
  const joined = new Api.MessageService({
    id: 7,
    date: 1_700_000_000,
    peerId: inGroup,
    fromId: by(fixture.friend),
    action: new Api.MessageActionChatAddUser({ users: [fixture.friend.id] }),
  });
  expect(messageJson(joined)).toMatchObject({ action: 'chatAddUser', text: '' });
  expect(messageJson(forumMessage()).action).toBeNull();
});

test('a found message names its chat and its author', async () => {
  await using offline = offlineClient();
  const found = await foundMessagesJson(
    offline.client,
    [textMessage(8, inGroup, 'harbour', { fromId: by(fixture.stranger) })],
    [fixture.group, fixture.stranger],
  );
  expect(found).toMatchObject([{ author: sam, chat: harbourChat, text: 'harbour' }]);
  expect(offline.requests).toEqual([]);
});
