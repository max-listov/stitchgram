import { Api, type TelegramClient } from 'teleproto';
import type { Entity } from 'teleproto/define';
import { refusal } from '../core/errors';

/** A broadcast channel or a supergroup. Telegram serves basic groups through other methods. */
export const isChannel = (entity: unknown): entity is Api.Channel =>
  entity instanceof Api.Channel;
export const isBasicGroup = (entity: unknown): entity is Api.Chat =>
  entity instanceof Api.Chat;
export const isPerson = (entity: unknown): entity is Api.User | Api.UserEmpty =>
  entity instanceof Api.User || entity instanceof Api.UserEmpty;

const personName = (user: Api.User) =>
  [user.firstName, user.lastName].filter(Boolean).join(' ') ||
  user.username ||
  String(user.id);

export function personJson(user: Api.User) {
  return {
    id: String(user.id),
    name: personName(user),
    username: user.username ?? null,
    bot: user.bot === true,
  };
}

/**
 * Outside channels, message IDs number the whole account, and Telegram deletes by ID alone.
 * Without this check an ID from another conversation would be accepted.
 */
export async function requireOwnMessages(
  client: TelegramClient,
  entity: Entity,
  ids: readonly number[],
) {
  if (isChannel(entity)) return;
  const found = new Set(
    (await client.getMessages(entity, { ids: [...ids] }))
      .filter(Boolean)
      .map(({ id }) => id),
  );
  if (ids.some((id) => !found.has(id)))
    throw refusal('A message ID does not belong to this chat; nothing was changed', 404);
}
