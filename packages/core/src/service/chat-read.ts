import { Api, type TelegramClient, utils } from 'teleproto';
import { describePeer } from '../activity/telegram-peers';
import { refusal } from '../core/errors';
import { isBasicGroup, isChannel, personJson } from '../telegram/chat';
import { peer } from '../telegram/peer';
import type { OperationInput, OperationsOf } from './operations';

type Role = 'owner' | 'admin' | 'member' | 'banned';
const matches = (search: string | undefined) => {
  const wanted = search?.toLowerCase();
  return ({ name, username }: { name: string; username: string | null }) =>
    !wanted ||
    name.toLowerCase().includes(wanted) ||
    !!username?.toLowerCase().includes(wanted);
};
const usersById = (users: Api.TypeUser[]) =>
  new Map(
    users
      .filter((user) => user instanceof Api.User)
      .map((user) => [String(user.id), user]),
  );

function participantFilter({ role, search = '' }: OperationInput<'listMembers'>) {
  if (role === 'admins') return new Api.ChannelParticipantsAdmins();
  if (role === 'bots') return new Api.ChannelParticipantsBots();
  if (role === 'banned') return new Api.ChannelParticipantsKicked({ q: search });
  return search
    ? new Api.ChannelParticipantsSearch({ q: search })
    : new Api.ChannelParticipantsRecent();
}
function participant(
  entry: Api.TypeChannelParticipant | Api.TypeChatParticipant,
): { id: string; role: Role } | null {
  if (
    entry instanceof Api.ChannelParticipantCreator ||
    entry instanceof Api.ChatParticipantCreator
  )
    return { id: String(entry.userId), role: 'owner' };
  if (
    entry instanceof Api.ChannelParticipantAdmin ||
    entry instanceof Api.ChatParticipantAdmin
  )
    return { id: String(entry.userId), role: 'admin' };
  if (entry instanceof Api.ChannelParticipantBanned)
    return entry.peer instanceof Api.PeerUser
      ? { id: String(entry.peer.userId), role: 'banned' }
      : null;
  return 'userId' in entry ? { id: String(entry.userId), role: 'member' } : null;
}
function membersOf(
  entries: (Api.TypeChannelParticipant | Api.TypeChatParticipant)[],
  users: Api.TypeUser[],
) {
  const known = usersById(users);
  return entries.flatMap((entry) => {
    const found = participant(entry);
    const user = found && known.get(found.id);
    return user ? [{ ...personJson(user), role: found.role }] : [];
  });
}

export function chatReadService(
  client: TelegramClient,
): OperationsOf<
  'getMe' | 'getChat' | 'findChats' | 'listContacts' | 'listMembers' | 'listTopics'
> {
  return {
    async getMe() {
      const me = await client.getMe();
      return { ok: true, ...personJson(me), premium: me.premium === true };
    },
    async getChat(p) {
      const entity = await peer(client, p.channel);
      const id = utils.getPeerId(entity);
      const chat = describePeer(id, undefined, entity);
      if (!chat) throw refusal('This chat is not accessible', 404);
      const shared = {
        ok: true as const,
        id,
        kind: chat.kind,
        title: chat.title,
        username: chat.username,
      };
      if (entity instanceof Api.User) {
        const { fullUser } = await client.invoke(
          new Api.users.GetFullUser({ id: entity }),
        );
        return {
          ...shared,
          about: fullUser.about ?? '',
          members: null,
          forum: false,
          linkedChatId: null,
          pinnedMessageId: fullUser.pinnedMsgId ?? null,
        };
      }
      const { fullChat } = isBasicGroup(entity)
        ? await client.invoke(new Api.messages.GetFullChat({ chatId: entity.id }))
        : await client.invoke(new Api.channels.GetFullChannel({ channel: entity }));
      if (!(fullChat instanceof Api.ChannelFull) && !(fullChat instanceof Api.ChatFull))
        throw refusal('This chat is not accessible', 404);
      const channel = fullChat instanceof Api.ChannelFull ? fullChat : undefined;
      return {
        ...shared,
        about: fullChat.about,
        members:
          channel?.participantsCount ??
          (isBasicGroup(entity) ? entity.participantsCount : null),
        forum: isChannel(entity) && entity.forum === true,
        linkedChatId: channel?.linkedChatId ? `-100${channel.linkedChatId}` : null,
        pinnedMessageId: fullChat.pinnedMsgId ?? null,
      };
    },
    async findChats(p) {
      const found = await client.invoke(
        new Api.contacts.Search({ q: p.query, limit: p.limit }),
      );
      const known = new Set(found.myResults.map((id) => utils.getPeerId(id)));
      const chats = [];
      for (const entity of [...found.users, ...found.chats]) {
        const chat = describePeer(utils.getPeerId(entity), undefined, entity);
        if (chat) chats.push({ ...chat, known: known.has(chat.id) });
      }
      chats.sort((a, b) => Number(b.known) - Number(a.known));
      return { ok: true, chats: chats.slice(0, p.limit) };
    },
    async listContacts(p) {
      const contacts = (await client.getContacts())
        .map(personJson)
        .filter(matches(p.search));
      contacts.sort((a, b) => a.name.localeCompare(b.name));
      return { ok: true, total: contacts.length, contacts: contacts.slice(0, p.limit) };
    },
    async listMembers(p) {
      const entity = await peer(client, p.channel);
      if (isChannel(entity)) {
        const page = await client.invoke(
          new Api.channels.GetParticipants({
            channel: entity,
            filter: participantFilter(p),
            offset: p.offset,
            limit: p.limit,
          }),
        );
        if (!(page instanceof Api.channels.ChannelParticipants))
          throw refusal('Members are unavailable', 502);
        const reached = p.offset + page.participants.length;
        return {
          ok: true,
          total: page.count,
          // Telegram itself searches members and banned people, but not administrators or bots.
          members: membersOf(page.participants, page.users).filter(matches(p.search)),
          nextOffset:
            page.participants.length > 0 && reached < page.count ? reached : null,
        };
      }
      if (!isBasicGroup(entity)) throw refusal('Only groups and channels have members');
      if (p.role === 'banned')
        throw refusal('A basic group keeps no list of banned people');
      const full = await client.invoke(
        new Api.messages.GetFullChat({ chatId: entity.id }),
      );
      const listed =
        full.fullChat instanceof Api.ChatFull &&
        full.fullChat.participants instanceof Api.ChatParticipants
          ? full.fullChat.participants.participants
          : null;
      if (!listed) throw refusal('Members are unavailable', 403);
      const members = membersOf(listed, full.users)
        .filter(matches(p.search))
        .filter(
          ({ role, bot }) =>
            p.role === 'all' ||
            (p.role === 'bots' ? bot : role === 'owner' || role === 'admin'),
        );
      const reached = p.offset + p.limit;
      return {
        ok: true,
        total: members.length,
        members: members.slice(p.offset, reached),
        nextOffset: reached < members.length ? reached : null,
      };
    },
    async listTopics(p) {
      const entity = await peer(client, p.channel);
      if (!isChannel(entity) || !entity.forum) throw refusal('This chat has no topics');
      const page = await client.getForumTopics(entity, {
        search: p.search,
        limit: p.limit,
      });
      return {
        ok: true,
        total: page.count,
        topics: page.topics
          .filter((topic) => topic instanceof Api.ForumTopic)
          .map((topic) => ({
            id: topic.id,
            title: topic.title,
            closed: topic.closed === true,
            pinned: topic.pinned === true,
            unread: topic.unreadCount,
          })),
      };
    },
  };
}
