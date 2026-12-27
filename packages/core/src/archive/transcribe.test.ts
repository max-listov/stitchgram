import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArchiveSource } from '@stitchgram/shared/archive';
import { environment } from '../env';
import { archiveChannel } from './service';
import { transcribeArchive } from './transcribe';

const path = environment.PATH;
const directories: string[] = [];
afterEach(async () => {
  environment.PATH = path;
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});

/** An archive with one voice message, and a command of the person that does `script`. */
async function voice(script: string) {
  const work = await mkdtemp(join(tmpdir(), 'tg-transcribe-'));
  directories.push(work);
  const source: ArchiveSource = {
    channel: '-1001',
    title: 'Example',
    page: async (offset) => ({
      total: 1,
      messages: offset
        ? []
        : [
            {
              id: 1,
              text: '',
              date: 1_700_000_000,
              groupedId: null,
              observedAt: '2026-10-04T00:00:00.000Z',
              raw: { id: 1 },
              media: {
                kind: 'voice',
                mime: 'audio/ogg',
                extension: 'ogg',
                expectedBytes: '5',
                duration: 1,
              },
            },
          ],
    }),
    download: async (_id, output) => {
      await writeFile(output, 'sound');
    },
  };
  const dir = join(work, 'archive');
  await archiveChannel(source, { channel: '-1001', dir });
  const bin = join(work, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'transcribe'), `#!/bin/sh\n${script}\n`);
  await chmod(join(bin, 'transcribe'), 0o755);
  environment.PATH = `${bin}:${path}`;
  return { dir, work };
}

test('the command of the person transcribes a saved voice message once', async () => {
  const { dir, work } = await voice(`
cd "$(dirname "$0")/.." && mkdir -p cache && cp "$1" cache/heard && echo run >> runs
echo '{"status":"done","engine":"fixture","error":null}' > cache/status.json
echo '[{"word":"Words","start":0,"end":1}]' > cache/words.json
echo Words > cache/transcript.txt
echo progress; pwd | sed 's/$/\\/cache/'`);
  for (let n = 0; n < 2; n++)
    expect((await transcribeArchive(dir)).results).toEqual([{ id: 1, status: 'done' }]);
  const text = (name: string) => readFile(join(work, name), 'utf8');
  expect(await text('cache/heard')).toBe('sound');
  expect(await text('runs')).toBe('run\n');
  expect(await text('archive/transcriptions/1/transcript.txt')).toBe('Words\n');
}, 20_000);

test('a failure of the command is a result with its reason', async () => {
  const { dir } = await voice('echo no engine >&2; exit 3');
  expect((await transcribeArchive(dir)).results).toEqual([
    { id: 1, status: 'error', error: 'transcribe ended with code 3: no engine' },
  ]);
}, 20_000);
