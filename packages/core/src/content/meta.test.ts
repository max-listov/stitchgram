import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMeta, updateMeta } from './meta';

test('metadata preserves source fields and refuses traversal and symlink media outside the selected folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'post-source-'));
  const folder = join(root, 'post');
  await mkdir(folder);
  try {
    await writeFile(join(folder, 'original.bin'), 'fixture');
    const path = join(folder, 'meta.json');
    await writeFile(
      path,
      JSON.stringify({
        text: 'Source text',
        media: ['original.bin'],
        originalMessages: [{ message: 'Source text' }],
      }),
    );
    expect(readMeta(folder).text).toBe('Source text');
    updateMeta(folder, { messageId: 12 });
    expect(readMeta(folder).originalMessages).toEqual([{ message: 'Source text' }]);
    await writeFile(join(root, 'outside.bin'), 'outside');
    await writeFile(
      path,
      JSON.stringify({ text: 'Source text', media: ['../outside.bin'] }),
    );
    expect(() => readMeta(folder)).toThrow(
      expect.objectContaining({ code: 'METADATA_MEDIA_INVALID' }),
    );
    await symlink(join(root, 'outside.bin'), join(folder, 'linked.bin'));
    await writeFile(path, JSON.stringify({ text: 'Source text', media: ['linked.bin'] }));
    expect(() => readMeta(folder)).toThrow(
      expect.objectContaining({ code: 'METADATA_MEDIA_INVALID' }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
