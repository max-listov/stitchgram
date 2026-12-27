import type { TelegramClient } from 'teleproto';
import { describePeer } from '../activity/telegram-peers';
import { dialogsFor } from './read';

type OwnChat = NonNullable<ReturnType<typeof describePeer>>;

const REMEMBERED_MS = 10 * 60_000;
/** With the service chat this is one page of Telegram. */
const RECENT = 99;

type ReadChats = (limit: number) => Promise<OwnChat[]>;

const chatsFrom =
  (client: TelegramClient): ReadChats =>
  async (limit) =>
    (await dialogsFor(client, limit)).flatMap(
      (dialog) => describePeer(String(dialog.id), dialog.title, dialog.entity) ?? [],
    );

/**
 * Every chat of the account, the most recent first. An account with hundreds of chats takes many requests to read,
 * and Telegram makes a caller wait who does that for each search. So the whole list is read once in ten minutes.
 * Between that, one request brings the chats with news: a new chat is always among them.
 */
export function rememberChats(read: ReadChats, now: () => number = Date.now) {
  let whole: { chats: Promise<OwnChat[]>; until: number } | undefined;

  return async (): Promise<OwnChat[]> => {
    if (!whole || whole.until <= now()) {
      const reading = {
        chats: read(Number.POSITIVE_INFINITY),
        until: now() + REMEMBERED_MS,
      };
      whole = reading;
      try {
        return await reading.chats;
      } catch (error) {
        if (whole === reading) whole = undefined;
        throw error;
      }
    }
    const [recent, remembered] = await Promise.all([read(RECENT), whole.chats]);
    const seen = new Set(recent.map(({ id }) => id));
    return [...recent, ...remembered.filter(({ id }) => !seen.has(id))];
  };
}

export const ownChats = (client: TelegramClient) => rememberChats(chatsFrom(client));
