import { AsyncLocalStorage } from 'node:async_hooks';
import { Api, type TelegramClient } from 'teleproto';
import { notUsable } from '../core/errors';
import { peer } from './peer';
import { replyAllowed, type WatchConfig } from './watch-config';

const lists = new WeakMap<TelegramClient, () => WatchConfig>();
/** Set only by runApproved after the owner confirmed a one-time approval. External callers cannot set it. */
const approvedRecipients = new AsyncLocalStorage<boolean>();

/** Gives a client the recipient list of its account. */
export function guardRecipients(client: TelegramClient, load: () => WatchConfig) {
  lists.set(client, load);
}

/** Runs an owner-approved send once without modifying the account's persistent allowlist. */
export function withApprovedRecipients<T>(work: () => Promise<T>): Promise<T> {
  return approvedRecipients.run(true, work);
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

/** Resolves a recipient and reports whether it is a personal contact outside the allowlist, without refusing. */
export async function inspectOutboundPeer(client: TelegramClient, id: unknown) {
  const load = lists.get(client);
  if (!load) throw notUsable('RECIPIENTS_UNAVAILABLE');
  const entity = await peer(client, id);
  const personal = entity instanceof Api.User || entity instanceof Api.UserEmpty;
  const self = entity instanceof Api.User && Boolean(entity.self);
  const outsideAllowlist = personal && !self && !replyAllowed(load(), String(entity.id));
  return { entity, personal, outsideAllowlist };
}

/** Resolve usernames first: the policy applies to the resolved recipient. */
export async function outboundPeer(client: TelegramClient, id: unknown) {
  // A client without its own list must not write by the rules of another account.
  const load = lists.get(client);
  if (!load) throw notUsable('RECIPIENTS_UNAVAILABLE');
  const entity = await peer(client, id);
  if (approvedRecipients.getStore() !== true) {
    assertReplyAllowed(
      load(),
      entity,
      entity instanceof Api.User || entity instanceof Api.UserEmpty,
    );
  }
  return entity;
}
