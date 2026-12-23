import { copyFile, mkdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { withArchiveLock } from './lock';
import { assetMatches } from './media';
import { ArchiveStore, atomicJson, fingerprint, optionalJson } from './store';
import { exportArchive } from './view';
import { normalizeWordTiming } from './word-timing';

const statusSchema = z.looseObject({
  status: z.literal('done'),
  engine: z.string(),
  error: z.null(),
});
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
        const child = Bun.spawn(['transcribe', input], {
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: 7_500_000,
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (code !== 0) throw new Error(`TRANSCRIBE_FAILED: ${code}: ${stderr.trim()}`);
        const cache = stdout.trim().split('\n').at(-1);
        if (!cache) throw new Error('TRANSCRIBE_CACHE_NOT_RETURNED');
        const status = statusSchema.parse(
          JSON.parse(await readFile(join(cache, 'status.json'), 'utf8')),
        );
        const rawWords = await readFile(join(cache, 'words.json'), 'utf8');
        const { words, timing } = normalizeWordTiming(JSON.parse(rawWords));
        const text = await readFile(join(cache, 'transcript.txt'), 'utf8');
        if (!text.trim() || words.length === 0) throw new Error('TRANSCRIPTION_EMPTY');
        await copyFile(join(cache, 'transcript.txt'), join(output, 'transcript.txt'));
        await copyFile(join(cache, 'words.json'), join(output, 'words.raw.json'));
        await atomicJson(join(output, 'words.json'), words);
        await atomicJson(join(output, 'timing.json'), timing);
        await copyFile(join(cache, 'status.json'), join(output, 'status.json'));
        await atomicJson(
          join(output, 'receipt.json'),
          receiptSchema.parse({
            id,
            sourceSha256: record.asset.sha256,
            observedAt: new Date().toISOString(),
            engine: status.engine,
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
