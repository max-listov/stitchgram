import { rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArchiveRecord, ArchiveSource } from '@stitchgram/shared/archive';
import { type ArchiveStore, fingerprint } from './store';

/** The original was not saved before Telegram lost the message. No later pass can get it. */
export const MESSAGE_DELETED = 'MESSAGE_DELETED';

export async function assetMatches(dir: string, record: ArchiveRecord) {
  if (record.asset?.status !== 'downloaded') return false;
  try {
    const actual = await fingerprint(join(dir, record.asset.path));
    return actual.bytes === record.asset.bytes && actual.sha256 === record.asset.sha256;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return false;
    throw error;
  }
}

/** A stopped pass can leave a finished file that its record does not know yet. After a deletion this is the only copy. */
export async function finishedAsset(dir: string, { asset, media }: ArchiveRecord) {
  if (asset?.status !== 'pending' || !media?.expectedBytes) return null;
  try {
    const actual = await fingerprint(join(dir, asset.path));
    return String(actual.bytes) === media.expectedBytes
      ? { ...asset, status: 'downloaded' as const, ...actual, error: null }
      : null;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Downloads what an earlier pass could not. An attachment that Telegram does not give out is not asked for again. */
export async function downloadMissing(
  store: ArchiveStore,
  source: ArchiveSource,
  record: ArchiveRecord,
) {
  const { asset } = record;
  if (
    !asset ||
    asset.status === 'downloaded' ||
    (asset.status === 'unavailable' && asset.error !== MESSAGE_DELETED)
  )
    return;
  await downloadRecord(store, source, record);
}

export async function downloadRecord(
  store: ArchiveStore,
  source: ArchiveSource,
  record: ArchiveRecord,
) {
  if (!record.media || !record.asset || record.deletedObservedAt) return record;
  if (await assetMatches(store.dir, record)) return record;
  const target = join(store.dir, record.asset.path);
  const temporary = `${target}.part`;
  record.asset = {
    ...record.asset,
    status: 'pending',
    bytes: null,
    sha256: null,
    error: null,
  };
  await store.saveRecord(record);
  try {
    if (record.media.kind === 'unsupported') throw new Error('UNSUPPORTED_MEDIA');
    await source.download(record.id, temporary);
    const actual = await fingerprint(temporary);
    if (actual.bytes === 0) throw new Error('EMPTY_DOWNLOAD');
    if (
      record.media.expectedBytes !== null &&
      BigInt(actual.bytes) !== BigInt(record.media.expectedBytes)
    ) {
      throw new Error(
        `SIZE_MISMATCH: expected ${record.media.expectedBytes}, received ${actual.bytes}`,
      );
    }
    await rename(temporary, target);
    record.asset = { ...record.asset, status: 'downloaded', ...actual, error: null };
  } catch (error) {
    await unlink(temporary).catch((failure) => {
      if (!(failure instanceof Error && 'code' in failure && failure.code === 'ENOENT'))
        throw failure;
    });
    const message = error instanceof Error ? error.message : String(error);
    record.asset = {
      ...record.asset,
      status: /MESSAGE_UNAVAILABLE|UNSUPPORTED_MEDIA|MEDIA_UNAVAILABLE/.test(message)
        ? 'unavailable'
        : 'error',
      error: message,
    };
  }
  await store.saveRecord(record);
  return record;
}
