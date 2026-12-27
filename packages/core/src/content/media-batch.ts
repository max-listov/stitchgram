import type { Stats } from 'node:fs';
import { link, lstat, mkdir, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { jsonDocumentSchema } from '@stitchgram/shared';
import { AppError } from 'stitchkit/contract';
import { ExclusiveLockError, withExclusiveLock } from 'stitchkit/files';
import { mapConcurrently } from 'stitchkit/primitives';
import { fingerprint } from '../archive/store';
import { notUsable } from '../core/errors';

type MediaConflictReason =
  | 'content_mismatch'
  | 'not_regular_file'
  | 'peer_mismatch'
  | 'invalid_metadata'
  | 'not_directory';

/** Files that load at the same time. More of them make Telegram ask for pauses. */
export const DOWNLOADS = 4;

export interface PlannedMediaItem {
  readonly messageId: number;
  readonly filename: string;
  readonly expectedBytes: string | null;
}

export interface ExistingBatchMeta {
  readonly raw: Record<string, unknown>;
  readonly media: string[];
  readonly originalMessages: Record<string, unknown>[];
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) return null;
    items.push(entry);
  }
  return items;
}

function readRecordArray(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  const items: Record<string, unknown>[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) return null;
    items.push(entry);
  }
  return items;
}

async function optionalLstat(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null;
    throw error;
  }
}

async function optionalStat(path: string): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null;
    if (isErrno(error, 'ENOTDIR')) {
      throw mediaFileConflict(
        '.',
        'not_directory',
        'Target path exists and is not a directory',
      );
    }
    throw error;
  }
}

function mediaFileConflict(
  file: string,
  reason: MediaConflictReason,
  message: string,
  messageId?: number,
): AppError {
  return new AppError('MEDIA_FILE_CONFLICT', {
    message,
    status: 409,
    retryable: false,
    details: {
      file,
      reason,
      ...(messageId !== undefined ? { messageId } : {}),
    },
  });
}

export async function withDownloadDirLock<T>(
  dir: string,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const existing = await optionalStat(dir);
  if (existing && !existing.isDirectory()) {
    throw mediaFileConflict(
      '.',
      'not_directory',
      'Target path exists and is not a directory',
    );
  }
  if (!existing) await mkdir(dir, { recursive: true });
  try {
    return await withExclusiveLock(join(dir, '.stitchgram.lock'), work, {
      label: 'media download',
      timeoutMs: 0,
      mode: 0o600,
      ownerlessGraceMs: null,
      signal,
    });
  } catch (error) {
    if (error instanceof ExclusiveLockError) {
      if (error.code === 'LOCK_ABORTED' || signal?.aborted) throw error;
      throw new AppError('MEDIA_DIR_LOCKED', {
        message: 'Target directory is currently locked by another download operation',
        status: 409,
        retryable: true,
        cause: error,
      });
    }
    throw error;
  }
}

export async function readExistingBatchMeta(
  dir: string,
  channelId?: string,
): Promise<ExistingBatchMeta | null> {
  const metaPath = join(dir, 'meta.json');
  const st = await optionalLstat(metaPath);
  if (!st) return null;
  if (!st.isFile()) {
    throw mediaFileConflict(
      'meta.json',
      'not_regular_file',
      'Target path already exists and is not a regular file: meta.json',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    throw mediaFileConflict(
      'meta.json',
      'invalid_metadata',
      'Target directory already contains incompatible meta.json',
    );
  }
  const doc = jsonDocumentSchema.safeParse(parsed);
  if (!doc.success) {
    throw mediaFileConflict(
      'meta.json',
      'invalid_metadata',
      'Target directory already contains incompatible meta.json',
    );
  }
  const raw = doc.data;
  const media = readStringArray(raw.media);
  const originalMessages = readRecordArray(raw.originalMessages);
  if (!media || !originalMessages) {
    throw mediaFileConflict(
      'meta.json',
      'invalid_metadata',
      'Target directory already contains incompatible meta.json',
    );
  }
  if (raw.channel !== undefined) {
    const validChannel =
      (typeof raw.channel === 'string' && raw.channel.trim().length > 0) ||
      (typeof raw.channel === 'number' && Number.isInteger(raw.channel));
    if (!validChannel) {
      throw mediaFileConflict(
        'meta.json',
        'invalid_metadata',
        'Target directory already contains incompatible meta.json',
      );
    }
    if (channelId !== undefined && String(raw.channel) !== String(channelId)) {
      throw mediaFileConflict(
        'meta.json',
        'peer_mismatch',
        'Target directory metadata belongs to a different Telegram peer',
      );
    }
  }
  return {
    raw,
    media,
    originalMessages,
  };
}

export function mergeBatchMeta(
  existing: ExistingBatchMeta | null,
  next: {
    readonly channelId?: string;
    readonly baseMeta: Record<string, unknown>;
    readonly media: string[];
    readonly originals: Record<string, unknown>[];
  },
): Record<string, unknown> {
  if (!existing) {
    return {
      ...(next.channelId !== undefined ? { channel: next.channelId } : {}),
      ...next.baseMeta,
      media: next.media,
      hasMedia: next.media.length > 0,
      originalMessages: next.originals,
    };
  }
  const mergedMedia = [...existing.media];
  const seenMedia = new Set(mergedMedia);
  for (const file of next.media) {
    if (seenMedia.has(file)) continue;
    seenMedia.add(file);
    mergedMedia.push(file);
  }
  const mergedOriginals = [...existing.originalMessages];
  const indexById = new Map<number, number>();
  for (const [index, entry] of mergedOriginals.entries()) {
    if (typeof entry.id === 'number' && Number.isInteger(entry.id)) {
      indexById.set(entry.id, index);
    }
  }
  for (const raw of next.originals) {
    const msgId =
      typeof raw.id === 'number' && Number.isInteger(raw.id) ? raw.id : undefined;
    const existingIndex = msgId !== undefined ? indexById.get(msgId) : undefined;
    if (existingIndex !== undefined) {
      mergedOriginals[existingIndex] = raw;
    } else {
      if (msgId !== undefined) indexById.set(msgId, mergedOriginals.length);
      mergedOriginals.push(raw);
    }
  }
  return {
    ...existing.raw,
    ...(existing.raw.channel === undefined && next.channelId !== undefined
      ? { channel: next.channelId }
      : {}),
    media: mergedMedia,
    hasMedia: mergedMedia.length > 0,
    originalMessages: mergedOriginals,
  };
}

export async function preflightMediaTargets(
  dir: string,
  planned: readonly PlannedMediaItem[],
): Promise<void> {
  for (const item of planned) {
    const st = await optionalLstat(join(dir, item.filename));
    if (!st) continue;
    if (!st.isFile()) {
      throw mediaFileConflict(
        item.filename,
        'not_regular_file',
        `Target media path already exists and is not a regular file: ${item.filename}`,
        item.messageId,
      );
    }
    if (item.expectedBytes !== null && BigInt(st.size) !== BigInt(item.expectedBytes)) {
      throw mediaFileConflict(
        item.filename,
        'content_mismatch',
        `Target file already exists with different content: ${item.filename}`,
        item.messageId,
      );
    }
  }
}

async function verifyExistingTarget(
  item: PlannedMediaItem,
  target: string,
  actual: { readonly bytes: number; readonly sha256: string },
): Promise<boolean> {
  const st = await optionalLstat(target);
  if (!st) return false;
  if (!st.isFile()) {
    throw mediaFileConflict(
      item.filename,
      'not_regular_file',
      `Target media path already exists and is not a regular file: ${item.filename}`,
      item.messageId,
    );
  }
  const existing = await fingerprint(target);
  if (existing.bytes === actual.bytes && existing.sha256 === actual.sha256) {
    return true;
  }
  throw mediaFileConflict(
    item.filename,
    'content_mismatch',
    `Target file already exists with different content: ${item.filename}`,
    item.messageId,
  );
}

/** Saves every file or none: names appear in the folder only after all of them are complete. */
export async function stageAndCommitMediaBatch(
  dir: string,
  planned: readonly PlannedMediaItem[],
  download: (item: PlannedMediaItem, stagingPath: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<string[]> {
  const stagingPaths: string[] = [];

  try {
    const staged = await mapConcurrently(planned, {
      limit: DOWNLOADS,
      signal,
      run: async (item) => {
        const target = join(dir, item.filename);
        const stagingPath = join(dir, `.${item.filename}.${crypto.randomUUID()}.part`);
        stagingPaths.push(stagingPath);
        await download(item, stagingPath);
        const actual = await fingerprint(stagingPath);
        if (
          actual.bytes === 0 ||
          (item.expectedBytes !== null &&
            BigInt(actual.bytes) !== BigInt(item.expectedBytes))
        ) {
          throw notUsable('MEDIA_INCOMPLETE');
        }
        const alreadyIdentical = await verifyExistingTarget(item, target, actual);
        return { item, target, stagingPath, actual, alreadyIdentical };
      },
    });

    const linkedTargets: string[] = [];
    try {
      for (const entry of staged) {
        if (entry.alreadyIdentical) continue;
        try {
          await link(entry.stagingPath, entry.target);
          linkedTargets.push(entry.target);
        } catch (error) {
          if (isErrno(error, 'EEXIST')) {
            await verifyExistingTarget(entry.item, entry.target, entry.actual);
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      for (const linked of linkedTargets) {
        await unlink(linked).catch((cleanupError) => {
          if (!isErrno(cleanupError, 'ENOENT')) throw cleanupError;
        });
      }
      throw error;
    }
    return planned.map((item) => item.filename);
  } finally {
    for (const stagingPath of stagingPaths) {
      await unlink(stagingPath).catch((cleanupError) => {
        if (!isErrno(cleanupError, 'ENOENT')) throw cleanupError;
      });
    }
  }
}
