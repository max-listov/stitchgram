/** An offline Telegram client for tests. It records every request that would leave. */
import { spyOn } from 'bun:test';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { StringSession } from 'teleproto/sessions';
import { guardRecipients } from '../telegram/send-policy';

const hash = bigInt(1);
export const fixture = {
  me: new Api.User({
    id: bigInt(42),
    accessHash: hash,
    self: true,
    firstName: 'Owner',
    phone: '15550100',
  }),
  friend: new Api.User({
    id: bigInt(501),
    accessHash: hash,
    firstName: 'Nina',
    lastName: 'Example',
    username: 'nina_example',
  }),
  stranger: new Api.User({
    id: bigInt(502),
    accessHash: hash,
    firstName: 'Sam',
    username: 'sam_example',
  }),
  /** Telegram's own account that sends sign-in codes. */
  codes: new Api.User({
    id: bigInt(777000),
    accessHash: hash,
    firstName: 'Service Codes',
  }),
  channel: new Api.Channel({
    id: bigInt(700),
    accessHash: hash,
    title: 'Harbour News',
    username: 'harbour_news',
    broadcast: true,
    photo: new Api.ChatPhotoEmpty(),
    date: 0,
  }),
  group: new Api.Channel({
    id: bigInt(701),
    accessHash: hash,
    title: 'Harbour Chat',
    megagroup: true,
    forum: true,
    photo: new Api.ChatPhotoEmpty(),
    date: 0,
  }),
  basic: new Api.Chat({
    id: bigInt(702),
    title: 'Small Group',
    photo: new Api.ChatPhotoEmpty(),
    participantsCount: 2,
    date: 0,
    version: 1,
  }),
};
const byName = new Map<string, Entity>([
  ['me', fixture.me],
  ['42', fixture.me],
  ['nina_example', fixture.friend],
  ['501', fixture.friend],
  ['sam_example', fixture.stranger],
  ['502', fixture.stranger],
  ['777000', fixture.codes],
  ['harbour_news', fixture.channel],
  ['-100700', fixture.channel],
  ['-100701', fixture.group],
  ['-702', fixture.basic],
]);

class OfflineClient extends TelegramClient {
  override getEntity(input: EntityLike): Promise<Entity>;
  override getEntity(input: EntityLike[]): Promise<Entity[]>;
  override async getEntity(input: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    const find = (item: EntityLike): Entity => {
      if (
        item instanceof Api.User ||
        item instanceof Api.Channel ||
        item instanceof Api.Chat
      )
        return item;
      const name =
        item instanceof Api.InputPeerUser
          ? String(item.userId)
          : item instanceof Api.InputPeerChannel
            ? `-100${item.channelId}`
            : String(item);
      const found = byName.get(name.replace(/^@/, ''));
      if (!found) throw new Error('unknown fixture peer');
      return found;
    };
    return Array.isArray(input) ? input.map(find) : find(input);
  }
}
export const textMessage = (
  id: number,
  peerId: Api.TypePeer,
  message = 'text',
  over: Partial<ConstructorParameters<typeof Api.Message>[0]> = {},
) => new Api.Message({ id, date: 1_700_000_000 + id, peerId, message, ...over });
export const inChannel = new Api.PeerChannel({ channelId: fixture.channel.id });
export const inGroup = new Api.PeerChannel({ channelId: fixture.group.id });
export const withFriend = new Api.PeerUser({ userId: fixture.friend.id });

/** One line of the chat list. */
export const dialogOf = (peer: Api.TypePeer, topMessage: number, unreadCount = 0) =>
  new Api.Dialog({
    peer,
    topMessage,
    readInboxMaxId: 0,
    readOutboxMaxId: 0,
    unreadCount,
    unreadMentionsCount: 0,
    unreadReactionsCount: 0,
    unreadPollVotesCount: 0,
    notifySettings: new Api.PeerNotifySettings({}),
  });

export function noUpdates(chats: Api.TypeChat[] = []) {
  return new Api.Updates({ updates: [], users: [], chats, date: 0, seq: 0 });
}
/** What Telegram answers to a send: the random ID is mapped to the new message. */
function sentUpdates(request: Api.AnyRequest, id = 9) {
  const randomIds = 'randomId' in request ? [request.randomId].flat() : [];
  const scheduled = 'scheduleDate' in request && request.scheduleDate;
  return new Api.Updates({
    updates: randomIds.flatMap((randomId, index) => {
      const message = textMessage(id + index, inChannel);
      return [
        new Api.UpdateMessageID({ id: id + index, randomId: bigInt(String(randomId)) }),
        scheduled
          ? new Api.UpdateNewScheduledMessage({ message })
          : new Api.UpdateNewChannelMessage({ message, pts: 1, ptsCount: 1 }),
      ];
    }),
    users: [],
    chats: [fixture.channel],
    date: 0,
    seq: 0,
  });
}

/** Lookups that the client makes for itself. They are not recorded. Only the dialog list can be answered by a test. */
function ownLookup(request: Api.AnyRequest, me: Api.User): unknown {
  if (request instanceof Api.users.GetUsers) return [me];
  if (request instanceof Api.messages.GetDialogs)
    return new Api.messages.Dialogs({
      dialogs: [],
      messages: [],
      topics: [],
      chats: [],
      users: [],
    });
  return undefined;
}

/** `answer` returns undefined to use the usual reply for a send. Only Nina may receive direct messages. */
export function offlineClient(
  answer: (request: Api.AnyRequest) => unknown = () => undefined,
  me = fixture.me,
) {
  const client = new OfflineClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const requests: Api.AnyRequest[] = [];
  const spies = [
    spyOn(client, 'invoke').mockImplementation(async (request) => {
      const own = ownLookup(request, me);
      if (own)
        return request instanceof Api.messages.GetDialogs
          ? (answer(request) ?? own)
          : own;
      requests.push(request);
      return answer(request) ?? sentUpdates(request);
    }),
  ];
  guardRecipients(client, () => ({
    enabled: false,
    wakeTarget: '',
    wakeOn: 'private',
    until: new Date(0).toISOString(),
    replyGuard: true,
    replyAllowlist: [{ id: 501, note: '' }],
  }));
  return {
    client,
    requests,
    last: () => requests.at(-1),
    async [Symbol.asyncDispose]() {
      for (const spy of spies) spy.mockRestore();
      await client.destroy();
    },
  };
}
