import { Api, type TelegramClient } from 'teleproto';
import { notUsable } from '../core/errors';
import { peer } from './peer';
import { replyAllowed, type WatchConfig } from './watch-config';

const lists = new WeakMap<TelegramClient, () => WatchConfig>();
/** Gives a client the recipient list of its account. */
export function guardRecipients(client: TelegramClient, load: () => WatchConfig) {
  lists.set(client, load);
}

export function assertReplyAllowed(
  config: WatchConfig,
  entity: { id: { toString(): string }; self?: boolean },
  personal: boolean,
) {
  if (personal && !entity.self && !replyAllowed(config, String(entity.id))) {
    throw notUsable('RECIPIENT_NOT_ALLOWED');
  }
}

/** Resolve usernames first: the policy applies to the resolved recipient. */
export async function outboundPeer(client: TelegramClient, id: unknown) {
  // A client without its own list must not write by the rules of another account.
  const load = lists.get(client);
  if (!load) throw notUsable('RECIPIENTS_UNAVAILABLE');
  const entity = await peer(client, id);
  assertReplyAllowed(
    load(),
    entity,
    entity instanceof Api.User || entity instanceof Api.UserEmpty,
  );
  return entity;
}
