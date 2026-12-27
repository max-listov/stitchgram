import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { runTextCommand, serviceSearchPath } from 'stitchkit/process';
import { z } from 'zod';
import { standalone } from '../core/paths';
import { environment } from '../env';
import { normalizeWordTiming } from './word-timing';

const COMMAND = 'transcribe';
const statusSchema = z.looseObject({
  status: z.literal('done'),
  engine: z.string(),
  error: z.null(),
});

/** The installed program looks in the usual folders, because launchd names no others. */
const usualFolders = () =>
  serviceSearchPath({ first: [dirname(process.execPath)], homeDirectory: homedir() });
/** The command belongs to the person and not to the service, so a computer can be without it. */
export const canTranscribe = () =>
  Bun.which(COMMAND, { PATH: standalone ? usualFolders() : environment.PATH }) !== null;

/**
 * Whoever can replace this command of the person would run code with everything that macOS allows the service, so the
 * installed program gives these rights up.
 */
async function run(input: string, signal?: AbortSignal): Promise<string> {
  const { stdout } = await runTextCommand({
    executable: COMMAND,
    args: [input],
    ...(standalone && { rights: 'own', env: { PATH: usualFolders() } }),
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 7_500_000,
    maxOutputBytes: 16 * 1024 * 1024,
    signal,
  });
  return stdout;
}

/** The words in a sound or video file. `folder` keeps what the command wrote. */
export async function transcribeFile(input: string, signal?: AbortSignal) {
  const folder = (await run(input, signal)).trim().split('\n').at(-1);
  if (!folder) throw new Error('TRANSCRIBE_CACHE_NOT_RETURNED');
  const read = (name: string) => readFile(join(folder, name), 'utf8');
  const { engine } = statusSchema.parse(JSON.parse(await read('status.json')));
  const { words, timing } = normalizeWordTiming(JSON.parse(await read('words.json')));
  const text = await read('transcript.txt');
  if (!text.trim() || words.length === 0) throw new Error('TRANSCRIPTION_EMPTY');
  return { folder, engine, text, words, timing };
}
