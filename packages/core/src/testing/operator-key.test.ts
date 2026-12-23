import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedOperatorKey } from '../server/operator-key';

test('no configured API key creates stable private operator key and local profile without changing listener', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tg-key-'));
  try {
    const key = managedOperatorKey('', 3030, dir);
    expect(key).toHaveLength(43);
    expect(managedOperatorKey('', 3030, dir)).toBe(key);
    const profile = JSON.parse(
      await readFile(join(dir, '.config/stitchgram/profiles/local.json'), 'utf8'),
    );
    expect(profile.token).toBe(key);
    expect(profile.url).toBe('http://127.0.0.1:3030');
    expect((await stat(join(dir, '.config/stitchgram/operator.key'))).mode & 0o077).toBe(
      0,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
