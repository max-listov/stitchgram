import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = mkdtempSync(join(tmpdir(), 'stitchgram-converse-'));
afterEach(() => rmSync(directory, { recursive: true, force: true }));

/** Starts the questions in a real terminal and waits for the first one. */
async function asked(marker: string) {
  let seen = '';
  const shown = Promise.withResolvers<void>();
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, '../testing/fixture-questions.ts'), marker],
    {
      terminal: {
        cols: 100,
        rows: 30,
        data(_terminal, bytes) {
          seen += new TextDecoder().decode(bytes);
          if (seen.includes('api_id:')) shown.resolve();
        },
      },
    },
  );
  await Promise.race([shown.promise, child.exited]);
  return child;
}
async function exitCode(child: Bun.Subprocess): Promise<number | 'still runs'> {
  const code = await Promise.race([
    child.exited,
    Bun.sleep(5_000).then(() => 'still runs' as const),
  ]);
  if (code === 'still runs') child.kill('SIGKILL');
  return code;
}

test('a question ends when its terminal closes or a signal comes, and the work cleans up', async () => {
  const endings: Record<string, (child: Bun.Subprocess) => void> = {
    closed: (child) => child.terminal?.close(),
    hangup: (child) => child.kill('SIGHUP'),
    terminated: (child) => child.kill('SIGTERM'),
  };
  const results = await Promise.all(
    Object.entries(endings).map(async ([name, stop]) => {
      const marker = join(directory, name);
      const child = await asked(marker);
      stop(child);
      return [name, await exitCode(child), existsSync(marker)];
    }),
  );
  expect(results).toEqual([
    ['closed', 1, true],
    ['hangup', 1, true],
    ['terminated', 1, true],
  ]);
}, 20_000);
