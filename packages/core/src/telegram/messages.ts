import { messageSchema } from '@stitchgram/shared';
import { Api, type TelegramClient, utils } from 'teleproto';
import type { Entity } from 'teleproto/define';
import { describePeer } from '../activity/telegram-peers';
import { serializeMessage } from '../archive/telegram';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { isBasicGroup, isChannel, isPerson } from './chat';

const log = createLogger('stitchgram:messages');
type Message = Api.Message | Api.MessageService;
/** Messages of a forum outside every topic belong to its first one. Telegram does not write that on them. */
export const GENERAL_TOPIC = 1;

/** What one page of messages refers to, by peer ID, message ID and topic ID. */
interface Around {
  people: ReadonlyMap<string, Entity>;
  /** The ID of the account, for its own messages in a private chat. */
  me: string | null;
  answered: ReadonlyMap<number, Message>;
  topics: ReadonlyMap<number, string>;
}
const nothing: Around = {
  people: new Map(),
  me: null,
  answered: new Map(),
  topics: new Map(),
};

function peerJson(id: string, entity: Entity | undefined) {
  const found = describePeer(id, undefined, entity);
  return {
    id,
    name: found && found.title !== id ? found.title : null,
    username: found?.username ?? null,
    kind: found?.kind ?? null,
  };
}

const isOwnPrivate = (message: Message) =>
  !message.fromId && message.out === true && message.peerId instanceof Api.PeerUser;
/** Telegram names no sender when the chat itself writes: a channel post or an anonymous administrator. */
const senderOf = (message: Message, me: string | null) =>
  message.fromId
    ? utils.getPeerId(message.fromId)
    : isOwnPrivate(message) && me
      ? me
      : utils.getPeerId(message.peerId);
function authorJson(message: Message, { people, me }: Around) {
  const id = senderOf(message, me);
  const signature = message instanceof Api.Message ? message.postAuthor : undefined;
  return { ...peerJson(id, people.get(id)), ...(signature ? { signature } : {}) };
}

function placeOf(message: Message, people: Around['people']) {
  const chat = people.get(utils.getPeerId(message.peerId));
  const general = isChannel(chat) && chat.forum === true ? GENERAL_TOPIC : null;
  const header = message.replyTo;
  if (!(header instanceof Api.MessageReplyHeader))
    return { topicId: general, answers: null };
  const { forumTopic, replyToPeerId } = header;
  // The library writes null for a field that Telegram left out, although the type says undefined.
  const topId = header.replyToTopId ?? null;
  const messageId = header.replyToMsgId ?? null;
  return {
    topicId: forumTopic ? (topId ?? messageId) : general,
    // A message that answers nobody still names its topic here.
    answers:
      messageId === null || (forumTopic && topId === null)
        ? null
        : {
            messageId,
            ...(replyToPeerId ? { chatId: utils.getPeerId(replyToPeerId) } : {}),
          },
  };
}

function forwardedJson(message: Message, people: Around['people']) {
  const from = message instanceof Api.Message ? message.fwdFrom : undefined;
  if (!from) return null;
  if (!from.fromId)
    return { id: null, name: from.fromName ?? null, username: null, kind: null };
  const id = utils.getPeerId(from.fromId);
  const source = peerJson(id, people.get(id));
  return { ...source, name: source.name ?? from.fromName ?? null };
}

function actionOf(message: Message) {
  if (!(message instanceof Api.MessageService)) return null;
  const name = message.action.className.replace(/^MessageAction/, '');
  return name.charAt(0).toLowerCase() + name.slice(1);
}

export function messageJson(message: Message, around = nothing, raw = false) {
  const source = serializeMessage(message);
  const { topicId, answers } = placeOf(message, around.people);
  const answered =
    answers && !answers.chatId ? around.answered.get(answers.messageId) : undefined;
  const post = message instanceof Api.Message ? message : undefined;
  return messageSchema.parse({
    id: message.id,
    date: new Date(message.date * 1000).toISOString(),
    author: authorJson(message, around),
    topic:
      topicId === null
        ? null
        : { id: topicId, title: around.topics.get(topicId) ?? null },
    replyTo: answers && {
      ...answers,
      author: answered ? authorJson(answered, around) : null,
    },
    forwardedFrom: forwardedJson(message, around.people),
    action: actionOf(message),
    text: source.text,
    hasMedia: !!message.media,
    mediaType: source.media?.kind ?? null,
    views: post?.views,
    forwards: post?.forwards,
    replies: post?.replies?.replies,
    groupedId: source.groupedId,
    editDate: post?.editDate ? new Date(post.editDate * 1000).toISOString() : undefined,
    entities: source.raw.entities ?? [],
    reactions: source.raw.reactions ?? null,
    ...(raw ? { raw: source.raw } : {}),
    observedAt: source.observedAt,
  });
}

/** Everybody that Telegram described together with these messages. */
function peopleOf(messages: readonly Message[], more: readonly Entity[] = []) {
  const people = new Map<string, Entity>();
  const add = (entity: Entity | undefined) => {
    if (isPerson(entity) || isChannel(entity) || isBasicGroup(entity))
      people.set(utils.getPeerId(entity), entity);
  };
  for (const message of messages) {
    for (const entity of message._entities?.values() ?? []) add(entity);
    for (const place of [message, message.forward]) {
      add(place?.chat);
      add(place?.sender);
    }
  }
  more.forEach(add);
  return people;
}

/** The messages are already read. A lookup that Telegram refuses leaves a null in them and does not lose them. */
async function lookUp<T>(what: string, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    log.warn('message details are incomplete', { what, cause: safeCause(error) });
    return null;
  }
}

async function ownId(client: TelegramClient, messages: readonly Message[]) {
  return messages.some(isOwnPrivate)
    ? lookUp('account', async () => String((await client.getMe()).id))
    : null;
}

/**
 * Messages of one chat as an answer: who wrote each one, in which topic and to whom. The messages
 * and topics that the page only refers to take one request each.
 */
export async function chatMessagesJson(
  client: TelegramClient,
  chat: Entity,
  messages: readonly Message[],
  raw = false,
) {
  const people = peopleOf(messages, [chat]);
  const places = messages.map((message) => placeOf(message, people));
  const answered = new Map(messages.map((message) => [message.id, message]));
  const absent = new Set(
    places.flatMap(({ answers }) =>
      answers && !answers.chatId && !answered.has(answers.messageId)
        ? [answers.messageId]
        : [],
    ),
  );
  const topicIds = new Set(
    places.flatMap(({ topicId }) => (topicId === null ? [] : [topicId])),
  );
  const [me, earlier, named] = await Promise.all([
    ownId(client, messages),
    absent.size > 0
      ? lookUp('answered messages', async () =>
          (await client.getMessages(chat, { ids: [...absent] })).filter(Boolean),
        )
      : null,
    topicIds.size > 0
      ? lookUp('topics', async () =>
          (await client.getForumTopicsByID(chat, [...topicIds])).topics.filter(
            (topic) => topic instanceof Api.ForumTopic,
          ),
        )
      : null,
  ]);
  const found = earlier ?? [];
  for (const message of found) answered.set(message.id, message);
  const around: Around = {
    people: new Map([...peopleOf(found), ...people]),
    me,
    answered,
    topics: new Map(named?.map(({ id, title }) => [id, title])),
  };
  return messages.map((message) => messageJson(message, around, raw));
}

/** Messages of many chats, as a search finds them. Their topics and the messages that they answer are not read. */
export async function foundMessagesJson(
  client: TelegramClient,
  messages: readonly Message[],
  known: readonly Entity[],
  raw = false,
) {
  const people = peopleOf(messages, known);
  const around = { ...nothing, people, me: await ownId(client, messages) };
  return messages.map((message) => {
    const chat = utils.getPeerId(message.peerId);
    return {
      ...messageJson(message, around, raw),
      chat: peerJson(chat, people.get(chat)),
    };
  });
}
