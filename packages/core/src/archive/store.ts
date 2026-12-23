import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ArchiveRecord,
  type ArchiveSource,
  type Checkpoint,
  checkpointSchema,
  recordSchema,
} from '@stitchgram/shared/archive';
import { writeFileAtomic } from 'stitchkit/files';

export async function atomicJson(path: string, data: unknown) {
  await writeFileAtomic(path, `${JSON.stringify(data, null, 2)}\n`, {
    mode: 0o600,
    durability: 'directory',
  });
}

export async function fingerprint(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes: (await stat(path)).size, sha256: hash.digest('hex') };
}

export async function optionalJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Why this source cannot continue the archive, or null. Outside channels every account counts messages in its own way:
 * another account would compare the saved messages with unrelated ones.
 */
export async function sourceConflict(
  checkpoint: Checkpoint,
  source: Pick<ArchiveSource, 'channel' | 'account'>,
) {
  if (checkpoint.channel !== source.channel) return 'ARCHIVE_CHANNEL_MISMATCH';
  const account = await source.account?.();
  if (account === undefined || checkpoint.account === account) return null;
  return checkpoint.account === undefined
    ? 'ARCHIVE_ACCOUNT_UNKNOWN'
    : 'ARCHIVE_ACCOUNT_MISMATCH';
}

export class ArchiveStore {
  constructor(readonly dir: string) {}
  path(id: number) {
    return join(this.dir, 'messages', String(id), 'message.json');
  }
  async initialize() {
    if ((await this.checkpoint()) === null) {
      const entries = await readdir(this.dir);
      if (entries.some((entry) => entry !== '.archive.lock'))
        throw new Error('ARCHIVE_DIR_NOT_EMPTY');
    }
    await mkdir(join(this.dir, 'messages'), { recursive: true });
  }
  async checkpoint() {
    const value = await optionalJson(join(this.dir, 'checkpoint.json'));
    return value === null ? null : checkpointSchema.parse(value);
  }
  async saveCheckpoint(value: Checkpoint) {
    await atomicJson(join(this.dir, 'checkpoint.json'), checkpointSchema.parse(value));
  }
  async record(id: number) {
    const value = await optionalJson(this.path(id));
    return value === null ? null : recordSchema.parse(value);
  }
  versionPath(record: ArchiveRecord, extension: string) {
    return `messages/${record.id}/observations/${record.observedAt.replaceAll(':', '-')}.${extension}`;
  }
  async saveVersion(record: ArchiveRecord) {
    await mkdir(join(this.dir, 'messages', String(record.id), 'observations'), {
      recursive: true,
    });
    await atomicJson(
      join(this.dir, this.versionPath(record, 'json')),
      recordSchema.parse(record),
    );
  }
  /** Earlier versions of one message, the oldest first. */
  async versions(id: number): Promise<ArchiveRecord[]> {
    const folder = join(this.dir, 'messages', String(id), 'observations');
    const names = await readdir(folder).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    });
    return Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map(async (name) => recordSchema.parse(await optionalJson(join(folder, name)))),
    );
  }
  async saveRecord(record: ArchiveRecord) {
    await mkdir(join(this.dir, 'messages', String(record.id)), {
      recursive: true,
    });
    await atomicJson(this.path(record.id), recordSchema.parse(record));
  }
}
