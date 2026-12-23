import { AppError } from 'stitchkit/contract';

/** Telegram sends sign-in codes here. No key opens it: a code lets another device into the account. */
export const SERVICE_CHAT = '777000';

export function refuseServiceChat(entity: {
  className?: string;
  id?: { toString(): string };
}): void {
  if (entity.className?.startsWith('User') && String(entity.id) === SERVICE_CHAT)
    throw new AppError('SERVICE_CHAT_CLOSED', {
      message: "Telegram's service chat has sign-in codes. Read it in Telegram itself.",
      status: 403,
      retryable: false,
    });
}

const userIn = (peer: unknown) =>
  typeof peer === 'object' && peer !== null && 'userId' in peer
    ? String(peer.userId)
    : null;
/** A message, a dialog or an update of that chat in a raw Telegram answer. */
function belongsToServiceChat(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false;
  return (
    ('peerId' in item && userIn(item.peerId) === SERVICE_CHAT) ||
    ('peer' in item && userIn(item.peer) === SERVICE_CHAT)
  );
}
export const withoutServiceChat = <T>(items: readonly T[]): T[] =>
  items.filter((item) => !belongsToServiceChat(item));
/** Telegram's own total, without the messages that the caller does not get. A total would confirm a guessed code. */
export const openTotal = (count: number, messages: readonly unknown[]) =>
  Math.max(0, count - (messages.length - withoutServiceChat(messages).length));
