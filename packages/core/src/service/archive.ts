import type { telegramInputs } from '@stitchgram/shared';
import type { ArchiveSource, Checkpoint } from '@stitchgram/shared/archive';
import { AppError } from 'stitchkit/contract';
import type { TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { archiveComments } from '../archive/comments';
import { refreshArchive } from '../archive/refresh';
import { archiveChannel } from '../archive/service';
import { ArchiveStore, sourceConflict } from '../archive/store';
import { telegramSource } from '../archive/telegram';
import { transcribeArchive } from '../archive/transcribe';
import { verifyArchive } from '../archive/view';
import { HttpError, notUsable, refusal } from '../core/errors';
import { createLogger } from '../core/logger';
import { externalPath } from '../core/paths';

const log = createLogger('stitchgram:archive');
/** The archive's own names for a failure. A saved error can go on with a path, a request or the output of a program. */
const known =
  /MESSAGE_UNAVAILABLE|MESSAGE_DELETED|MEDIA_UNAVAILABLE|UNSUPPORTED_MEDIA|EMPTY_DOWNLOAD|SIZE_MISMATCH|INTERRUPTED|NETWORK_FAILURE|FLOOD_WAIT|DISCUSSION_ACCESS_DENIED|MEDIA_MISSING_OR_HASH_MISMATCH|ORIGINAL_NOT_VERIFIED|TRANSCRIBE_FAILED|TRANSCRIBE_CACHE_NOT_RETURNED|TRANSCRIPTION_EMPTY/;
function incomplete(
  operation: keyof ReturnType<typeof archiveService>,
  errors: (string | undefined)[],
  unread = 0,
): never {
  const reasons: Record<string, number> = {};
  for (const error of errors) {
    const reason = known.exec(error ?? '')?.[0] ?? 'OTHER';
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  log.warn('archive incomplete', { operation, failed: errors.length, reasons, unread });
  throw new AppError('ARCHIVE_INCOMPLETE', {
    message: 'Archive operation is incomplete',
    status: 422,
    details: { complete: false },
  });
}
const conflicts = {
  ARCHIVE_CHANNEL_MISMATCH: 'The archive belongs to another chat.',
  ARCHIVE_ACCOUNT_MISMATCH:
    'Another account saved this archive. Its message IDs mean other messages here. Name that account in the call.',
  ARCHIVE_ACCOUNT_UNKNOWN:
    'This archive of a private chat or small group does not say which account saved it. Save the chat again in a new folder.',
};
async function requireSameSource(checkpoint: Checkpoint, source: ArchiveSource) {
  const conflict = await sourceConflict(checkpoint, source);
  if (conflict) throw refusal(conflicts[conflict], 409);
}
/** The chat of a saved archive. A chat resolved by its username is then known by its ID as well. */
async function savedSource(
  client: TelegramClient,
  checkpoint: Checkpoint,
  named?: string | number,
) {
  const source = await telegramSource(client, String(named ?? checkpoint.channel)).catch(
    (error: unknown) => {
      if (named === undefined && error instanceof HttpError && error.status === 404)
        throw refusal(
          'The archived chat cannot be found by its saved ID. Pass its username as channel.',
          404,
        );
      throw error;
    },
  );
  await requireSameSource(checkpoint, source);
  return source;
}
export function archiveService(client: TelegramClient) {
  return {
    async archiveComments(p: z.infer<typeof telegramInputs.archiveComments>) {
      const dir = externalPath(p.dir);
      const checkpoint = await new ArchiveStore(dir).checkpoint();
      if (!checkpoint) throw notUsable('ARCHIVE_NOT_FOUND');
      await savedSource(client, checkpoint, p.channel);
      const result = await archiveComments(dir, (id) =>
        telegramSource(client, checkpoint.channel, id),
      );
      const failed = result.threads.filter((thread) => thread.status !== 'done');
      if (failed.length)
        incomplete(
          'archiveComments',
          failed.map(({ error }) => error),
        );
      return { ok: true as const, ...result };
    },
    async archiveChannel(
      p: z.infer<typeof telegramInputs.archiveChannel>,
      signal?: AbortSignal,
    ) {
      const dir = externalPath(p.dir);
      const source = await telegramSource(client, p.channel);
      const saved = await new ArchiveStore(dir).checkpoint();
      if (saved) await requireSameSource(saved, source);
      const result = await archiveChannel(source, { ...p, dir }, signal);
      if (result.errors.length)
        incomplete(
          'archiveChannel',
          result.errors.map(({ error }) => error),
        );
      return { ok: true as const, ...result };
    },
    async refreshArchive(
      p: z.infer<typeof telegramInputs.refreshArchive>,
      signal?: AbortSignal,
    ) {
      const dir = externalPath(p.dir);
      const checkpoint = await new ArchiveStore(dir).checkpoint();
      if (!checkpoint) throw notUsable('ARCHIVE_NOT_FOUND');
      const result = await refreshArchive(
        dir,
        await savedSource(client, checkpoint, p.channel),
        signal,
      );
      if (result.errors.length || result.changes.unread)
        incomplete(
          'refreshArchive',
          result.errors.map(({ error }) => error),
          result.changes.unread,
        );
      return { ok: true as const, ...result };
    },
    async verifyArchive(p: z.infer<typeof telegramInputs.verifyArchive>) {
      const dir = externalPath(p.dir);
      if (!(await new ArchiveStore(dir).checkpoint()))
        throw notUsable('ARCHIVE_NOT_FOUND');
      const result = await verifyArchive(dir);
      return { ok: true as const, ...result };
    },
    async transcribeArchive(p: z.infer<typeof telegramInputs.transcribeArchive>) {
      const result = await transcribeArchive(externalPath(p.dir), p.videoIds);
      const failed = result.results.filter((item) => item.status !== 'done');
      if (failed.length)
        incomplete(
          'transcribeArchive',
          failed.map(({ error }) => error),
        );
      return { ok: true as const, ...result };
    },
  };
}
