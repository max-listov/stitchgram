import { lstat, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { messageSchema } from '@stitchgram/shared';
import { writeFileAtomic } from 'stitchkit/files';
import { type TelegramClient, utils } from 'teleproto';
import type { z } from 'zod';
import { describePeer } from '../activity/telegram-peers';
import { notUsable } from '../core/errors';
import { externalPath } from '../core/paths';
import { chatMessagesJson } from '../telegram/messages';
import { peer } from '../telegram/peer';
import type { Operations } from './operations';

type Message = z.infer<typeof messageSchema>;
const PAGE = 100;
const LIMITS = {
  /** One call stays shorter than the ten minutes that its clients wait. */
  messages: 20_000,
  /** Telegram asks for long pauses when hundreds of pages follow each other without any. */
  quickPages: 30,
  pauseMs: 1_000,
};

const isErrno = (error: unknown, code: string) =>
  error instanceof Error && 'code' in error && error.code === code;

async function requireNew(file: string) {
  try {
    await lstat(file);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return;
    throw error;
  }
  throw notUsable('FILE_EXISTS');
}

/** One message on each line, so a long file can be searched line by line. */
const document = (header: object, messages: readonly Message[]) =>
  `${JSON.stringify(header).slice(0, -1)},"messages":[\n${messages
    .map((message) => JSON.stringify(message))
    .join(',\n')}\n]}\n`;

export function historyService(
  client: TelegramClient,
  limits = LIMITS,
): Pick<Operations, 'saveHistory'> {
  return {
    async saveHistory(p, signal) {
      const file = externalPath(p.file);
      await requireNew(file);
      const entity = await peer(client, p.channel);
      const since = Date.parse(p.since) / 1000;
      const until = p.until === undefined ? null : Date.parse(p.until) / 1000;
      const pages: Message[][] = [];
      let count = 0;
      let offsetId = p.offsetId ?? 0;
      let complete = false;
      for (let page = 0; !complete && count < limits.messages; page++) {
        if (page >= limits.quickPages) await pause(limits.pauseMs, undefined, { signal });
        signal.throwIfAborted();
        const found = await client.getMessages(entity, {
          limit: PAGE,
          offsetId,
          // Telegram answers with messages before this second.
          offsetDate: until !== null && offsetId === 0 ? Math.ceil(until) : undefined,
        });
        const oldest = found.at(-1);
        // A page can be short in the middle of a history. Only an empty one is its end.
        complete = !oldest || found.some(({ date }) => date < since);
        if (!oldest) break;
        offsetId = oldest.id;
        const inside = found
          .filter(({ date }) => date >= since && (until === null || date < until))
          .reverse();
        if (inside.length === 0) continue;
        pages.push(await chatMessagesJson(client, entity, inside));
        count += inside.length;
      }
      const messages = pages.reverse().flat();
      const place = (message: Message | undefined) =>
        message ? { id: message.id, date: message.date } : null;
      const summary = {
        first: place(messages.at(0)),
        last: place(messages.at(-1)),
        complete,
        nextOffsetId: complete ? null : offsetId,
      };
      await mkdir(dirname(file), { recursive: true });
      try {
        await writeFileAtomic(
          file,
          document(
            {
              chat: describePeer(utils.getPeerId(entity), undefined, entity),
              since: p.since,
              until: p.until ?? null,
              savedAt: new Date().toISOString(),
              ...summary,
            },
            messages,
          ),
          { replace: false },
        );
      } catch (error) {
        throw isErrno(error, 'EEXIST') ? notUsable('FILE_EXISTS') : error;
      }
      return { ok: true, file, messages: messages.length, ...summary };
    },
  };
}
