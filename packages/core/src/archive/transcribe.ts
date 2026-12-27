import { copyFile, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { withArchiveLock } from './lock';
import { assetMatches } from './media';
import { transcribeFile } from './speech';
import { ArchiveStore, atomicJson, fingerprint, optionalJson } from './store';
import { exportArchive } from './view';

const receiptSchema = z.object({
  id: z.number().int(),
  sourceSha256: z.string(),
  observedAt: z.iso.datetime(),
  engine: z.string(),
  transcriptSha256: z.string(),
  wordsSha256: z.string(),
  rawWordsSha256: z.string().optional(),
  timingSha256: z.string().optional(),
});

async function reusable(dir: string, sha256: string) {
  const value = await optionalJson(join(dir, 'receipt.json'));
  if (value === null) return false;
  const receipt = receiptSchema.parse(value);
  if (receipt.sourceSha256 !== sha256) return false;
  try {
    const transcript = await fingerprint(join(dir, 'transcript.txt'));
    const words = await fingerprint(join(dir, 'words.json'));
    if (
      receipt.rawWordsSha256 &&
      (await fingerprint(join(dir, 'words.raw.json'))).sha256 !== receipt.rawWordsSha256
    )
      return false;
    if (
      receipt.timingSha256 &&
      (await fingerprint(join(dir, 'timing.json'))).sha256 !== receipt.timingSha256
    )
      return false;
    return (
      transcript.sha256 === receipt.transcriptSha256 &&
      words.sha256 === receipt.wordsSha256
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return false;
    throw error;
  }
}

export async function transcribeArchive(dir: string, videoIds: number[] = []) {
  return withArchiveLock(dir, async () => {
    const store = new ArchiveStore(dir);
    const checkpoint = await store.checkpoint();
    if (!checkpoint) throw new Error('ARCHIVE_NOT_FOUND');
    const results: { id: number; status: string; error?: string }[] = [];
    for (const id of checkpoint.messageIds) {
      const record = await store.record(id);
      if (!record?.media) continue;
      if (
        record.media.kind !== 'voice' &&
        record.media.kind !== 'audio' &&
        !videoIds.includes(id)
      )
        continue;
      if (!record.asset?.sha256 || !(await assetMatches(dir, record))) {
        results.push({ id, status: 'error', error: 'ORIGINAL_NOT_VERIFIED' });
        continue;
      }
      const output = join(dir, 'transcriptions', String(id));
      if (await reusable(output, record.asset.sha256)) {
        results.push({ id, status: 'done' });
        continue;
      }
      await mkdir(output, { recursive: true });
      const inputs = join(dir, '.transcription-input');
      await mkdir(inputs, { recursive: true });
      const input = join(inputs, `${record.asset.sha256}.${record.media.extension}`);
      await copyFile(join(dir, record.asset.path), input);
      try {
        const { folder, engine, words, timing } = await transcribeFile(input);
        await copyFile(join(folder, 'transcript.txt'), join(output, 'transcript.txt'));
        await copyFile(join(folder, 'words.json'), join(output, 'words.raw.json'));
        await atomicJson(join(output, 'words.json'), words);
        await atomicJson(join(output, 'timing.json'), timing);
        await copyFile(join(folder, 'status.json'), join(output, 'status.json'));
        await atomicJson(
          join(output, 'receipt.json'),
          receiptSchema.parse({
            id,
            sourceSha256: record.asset.sha256,
            observedAt: new Date().toISOString(),
            engine,
            transcriptSha256: (await fingerprint(join(output, 'transcript.txt'))).sha256,
            wordsSha256: (await fingerprint(join(output, 'words.json'))).sha256,
            rawWordsSha256: (await fingerprint(join(output, 'words.raw.json'))).sha256,
            timingSha256: (await fingerprint(join(output, 'timing.json'))).sha256,
          }),
        );
        await unlink(join(output, 'error.json')).catch((error: unknown) => {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
            throw error;
        });
        results.push({ id, status: 'done' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await atomicJson(join(output, 'error.json'), {
          id,
          error: message,
          observedAt: new Date().toISOString(),
        });
        results.push({ id, status: 'error', error: message });
      } finally {
        await unlink(input);
      }
    }
    const result = {
      observedAt: new Date().toISOString(),
      voiceAndAudio: results.length,
      done: results.filter((item) => item.status === 'done').length,
      results,
    };
    await atomicJson(join(dir, 'transcriptions.json'), result);
    await exportArchive(store, checkpoint);
    return result;
  });
}
