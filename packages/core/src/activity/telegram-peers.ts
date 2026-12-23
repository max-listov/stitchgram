import { Api, type TelegramClient, utils } from 'teleproto';
import { classifyMtprotoFailure } from '../telegram/failure';
import type { KnownPeer } from './peers';

/** Describes a chat for the app. `id` is the peer ID that calls use, with its channel prefix. */
export function describePeer(
  id: string,
  title: string | undefined,
  entity: unknown,
): KnownPeer | null {
  const username =
    entity &&
    typeof entity === 'object' &&
    'username' in entity &&
    typeof entity.username === 'string'
      ? entity.username
      : null;
  const peer = (kind: KnownPeer['kind'], name: string | undefined) => ({
    id,
    title: name || username || id,
    username,
    kind,
  });
  if (entity instanceof Api.User)
    return peer(
      entity.bot ? 'bot' : 'person',
      title || [entity.firstName, entity.lastName].filter(Boolean).join(' '),
    );
  if (entity instanceof Api.Channel)
    return peer(entity.megagroup ? 'group' : 'channel', title || entity.title);
  if (entity instanceof Api.Chat) return peer('group', title || entity.title);
  return null;
}

/** One Telegram request. Returns null when nobody has the username. */
export async function findUsername(
  client: TelegramClient,
  username: string,
): Promise<KnownPeer | null> {
  try {
    const found = await client.invoke(new Api.contacts.ResolveUsername({ username }));
    const entity = found.users[0] ?? found.chats[0];
    return entity ? describePeer(utils.getPeerId(entity), undefined, entity) : null;
  } catch (error) {
    if (classifyMtprotoFailure(error).kind === 'permanent') return null;
    throw error;
  }
}
