import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withExclusiveLock } from 'stitchkit/files';

export async function withArchiveLock<T>(
  dir: string,
  operation: () => Promise<T>,
): Promise<T> {
  await mkdir(dir, { recursive: true });
  return withExclusiveLock(join(dir, '.archive.lock'), operation, {
    label: 'channel archive',
    timeoutMs: 0,
    mode: 0o600,
    ownerlessGraceMs: null,
  });
}
