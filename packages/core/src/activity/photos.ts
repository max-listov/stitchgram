import type { TelegramClient } from 'teleproto';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';

const log = createLogger('stitchgram:photos');
const KEPT = 500;
const FRESH_MS = 24 * 3_600_000;
/** After a failure Telegram is not asked again at once. */
const RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 15_000;
const AT_ONCE = 4;

/** Reads the small profile photo of one peer. Returns null when the peer has none. */
export type ReadPhoto = (id: string, signal: AbortSignal) => Promise<Uint8Array | null>;

export function telegramPhoto(client: TelegramClient): ReadPhoto {
  return async (id, signal) => {
    if (client.connected !== true) throw new Error('Telegram is not connected');
    const entity = await client.getEntity(id === 'me' ? 'me' : Number(id));
    const photo = await client.downloadProfilePhoto(entity, { isBig: false, signal });
    return photo instanceof Uint8Array && photo[0] === 0xff && photo[1] === 0xd8
      ? photo
      : null;
  };
}

/**
 * A few photos are read at once and kept in memory. They stay outside the operation
 * limit, so a window full of avatars cannot delay or refuse a caller's request.
 */
export function peerPhotos(read: ReadPhoto, now: () => number = Date.now) {
  const kept = new Map<string, { image: string | null; until: number }>();
  const waiting = new Map<string, Promise<string | null>>();
  const queue: (() => void)[] = [];
  let active = 0;

  async function turn<T>(work: () => Promise<T>): Promise<T> {
    if (active >= AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve));
    else active++;
    try {
      return await work();
    } finally {
      // The place passes to the next in line, or becomes free.
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  }

  async function load(id: string): Promise<string | null> {
    const known = kept.get(id)?.image ?? null;
    let entry = { image: known, until: now() + RETRY_MS };
    try {
      const photo = await read(id, AbortSignal.timeout(TIMEOUT_MS));
      entry = {
        image: photo && Buffer.from(photo).toString('base64'),
        until: now() + FRESH_MS,
      };
    } catch (error) {
      log.debug('profile photo is not available', { cause: safeCause(error) });
    }
    kept.delete(id);
    kept.set(id, entry);
    for (const oldest of kept.keys()) {
      if (kept.size <= KEPT) break;
      kept.delete(oldest);
    }
    return entry.image;
  }
  return function photo(id: string): Promise<string | null> {
    const found = kept.get(id);
    if (found && found.until > now()) return Promise.resolve(found.image);
    const running = waiting.get(id);
    if (running) return running;
    const next = turn(() => load(id)).finally(() => waiting.delete(id));
    waiting.set(id, next);
    return next;
  };
}
