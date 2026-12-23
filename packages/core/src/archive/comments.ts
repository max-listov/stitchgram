import { join } from 'node:path';
import type { ArchiveSource } from '@stitchgram/shared/archive';
import { z } from 'zod';
import { withArchiveLock } from './lock';
import { archiveChannel } from './service';
import { ArchiveStore, atomicJson } from './store';
import { exportArchive } from './view';

const repliesSchema = z.looseObject({
  replies: z.number().int().nonnegative(),
  comments: z.boolean().optional(),
});

export async function archiveComments(
  dir: string,
  sourceFor: (id: number) => Promise<ArchiveSource>,
) {
  return withArchiveLock(dir, async () => {
    const store = new ArchiveStore(dir);
    const checkpoint = await store.checkpoint();
    if (!checkpoint) throw new Error('ARCHIVE_NOT_FOUND');
    const threads: { id: number; status: string; messages?: number; error?: string }[] =
      [];
    for (const id of checkpoint.messageIds) {
      const record = await store.record(id);
      if (!record) throw new Error(`CHECKPOINT_RECORD_MISSING: ${id}`);
      if (record.raw.replies == null) continue;
      const replies = repliesSchema.parse(record.raw.replies);
      if (replies.replies === 0) continue;
      try {
        const source = await sourceFor(id);
        const result = await archiveChannel(source, {
          channel: source.channel,
          dir: join(dir, 'threads', String(id)),
        });
        threads.push({
          id,
          status: result.complete ? 'done' : 'error',
          messages: result.messages,
          ...(result.errors.length ? { error: JSON.stringify(result.errors) } : {}),
        });
      } catch (error) {
        threads.push({
          id,
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      await atomicJson(join(dir, 'comments.json'), {
        observedAt: new Date().toISOString(),
        requested: true,
        threads,
      });
    }
    const result = {
      observedAt: new Date().toISOString(),
      requested: true as const,
      threads,
    };
    await atomicJson(join(dir, 'comments.json'), result);
    await exportArchive(store, checkpoint);
    return result;
  });
}
