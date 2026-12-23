import { expect, test } from 'bun:test';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveInputSchema } from '@stitchgram/shared/archive';
import { externalPath, repositoryRoot } from './paths';

test('consumer paths require absolute external storage, including symlink targets', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'consumer-path-'));
  try {
    expect(externalPath(join(outside, 'new/archive'))).toBe(join(outside, 'new/archive'));
    expect(() => externalPath('data/archive')).toThrow('absolute');
    expect(() => externalPath(repositoryRoot)).toThrow('outside');
    expect(() => externalPath(join(repositoryRoot, 'data/new'))).toThrow('outside');
    await symlink(repositoryRoot, join(outside, 'alias'));
    expect(() => externalPath(join(outside, 'alias/new/archive'))).toThrow('outside');
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test('archive input has no implicit channel or output directory', () => {
  expect(archiveInputSchema.safeParse({ dir: '/tmp/acme/archive' }).success).toBe(false);
  expect(archiveInputSchema.safeParse({ channel: '@acme' }).success).toBe(false);
});

test('library import needs no account configuration and creates no Telegram connection', async () => {
  const result = Bun.spawn(
    [
      'bun',
      '--eval',
      `const lib = await import(${JSON.stringify(join(repositoryRoot, 'packages/core/src/index.ts'))}); if (typeof lib.archiveChannel !== 'function') process.exit(2);`,
    ],
    {
      cwd: tmpdir(),
      env: { ...Bun.env, TG_API_ID: '', TG_API_HASH: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  expect(await result.exited).toBe(0);
  expect(await new Response(result.stderr).text()).toBe('');
});
