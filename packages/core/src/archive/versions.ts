import { constants, copyFile, mkdir, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  ArchiveRecord,
  ArchiveSource,
  SourceMessage,
} from '@stitchgram/shared/archive';
import { z } from 'zod';
import { assetMatches, downloadMissing, downloadRecord } from './media';
import type { ArchiveStore } from './store';

type Changed = 'text' | 'formatting' | 'attachment';
interface Change {
  messageId: number;
  /** When the archive noticed it, not when it happened. */
  observedAt: string;
  change: 'edited' | 'deleted';
  what?: Changed[];
  /** Telegram's own time of the last edit. */
  editedAt?: string | null;
  before?: string;
  after?: string;
}

export function newRecord(message: SourceMessage): ArchiveRecord {
  return {
    ...message,
    asset: message.media
      ? {
          status: 'pending',
          path: `messages/${message.id}/original.${message.media.extension}`,
          bytes: null,
          sha256: null,
          error: null,
        }
      : null,
  };
}

const file = z.looseObject({ id: z.coerce.string() });
const attached = z
  .looseObject({
    document: file.optional().catch(undefined),
    photo: file.optional().catch(undefined),
  })
  .optional()
  .catch(undefined);
const rawMedia = z.looseObject({
  media: z
    .looseObject({
      className: z.string(),
      document: file.optional().catch(undefined),
      photo: file.optional().catch(undefined),
      webpage: z.looseObject({ url: z.string() }).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  action: attached,
  editDate: z.number().nullish().catch(null),
});
/** The file itself, or the address of a link. The access data and the counters around it change without an edit. */
function attachment({ raw, media }: SourceMessage): { is: string | null; link: boolean } {
  if (!media) return { is: null, link: false };
  const { media: own, action } = rawMedia.parse(raw);
  if (own?.className === 'MessageMediaWebPage')
    return { is: own.webpage?.url ?? own.className, link: true };
  const found = own?.document ?? own?.photo ?? action?.photo;
  return { is: found ? found.id : (own?.className ?? media.kind), link: false };
}
/** Telegram adds, changes and drops the preview of a link by itself. It is the author's change only together with an edit. */
function newAttachment(before: SourceMessage, after: SourceMessage): boolean {
  const [old, now] = [attachment(before), attachment(after)];
  if (old.is === now.is) return false;
  return (
    !(old.link || now.link) ||
    (rawMedia.parse(before.raw).editDate ?? null) !==
      (rawMedia.parse(after.raw).editDate ?? null)
  );
}

/** One form for the same formatting, whatever the order of its fields and the version of the library. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined && item !== false)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, plain(item)]),
  );
}

/** Views, reactions and replies grow by themselves and make no version. */
export function whatChanged(before: SourceMessage, after: SourceMessage): Changed[] {
  return [
    ...(before.text === after.text ? [] : ['text' as const]),
    ...(JSON.stringify(plain(before.raw.entities ?? [])) ===
    JSON.stringify(plain(after.raw.entities ?? []))
      ? []
      : ['formatting' as const]),
    ...(newAttachment(before, after) ? ['attachment' as const] : []),
  ];
}

/** The library could not read this attachment when it was saved. A later version of it can. */
export const isUnread = ({ media, raw }: SourceMessage) =>
  media?.kind === 'unsupported' &&
  rawMedia.parse(raw).media?.className === 'MessageMediaUnsupported';

/** What the author changed. An attachment that became readable is the same attachment. */
export const editsOf = (before: SourceMessage, after: SourceMessage): Changed[] =>
  whatChanged(before, after).filter((part) => part !== 'attachment' || !isUnread(before));

/** Earlier versions whose attachment another one replaced. Their files are no longer in the channel. */
export const replacedAttachments = (
  record: ArchiveRecord,
  versions: readonly ArchiveRecord[],
): ArchiveRecord[] =>
  versions.filter(
    (version, index) =>
      version.asset &&
      editsOf(version, versions[index + 1] ?? record).includes('attachment'),
  );

/** Copies the original of an earlier version aside. Returns false when there is no file. */
async function keepOriginal(
  store: ArchiveStore,
  from: string,
  to: string,
): Promise<boolean> {
  const target = join(store.dir, to);
  await mkdir(dirname(target), { recursive: true });
  try {
    await copyFile(join(store.dir, from), `${target}.part`, constants.COPYFILE_FICLONE);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return false;
    throw error;
  }
  await rename(`${target}.part`, target);
  return true;
}

/**
 * Saves the message as it is now and keeps the earlier one in `observations/`. The old original is copied before
 * the record changes, so an interruption at any point leaves a consistent archive and the next pass finishes the work.
 */
export async function replaceRecord(
  store: ArchiveStore,
  source: ArchiveSource,
  before: ArchiveRecord,
  after: SourceMessage,
): Promise<void> {
  if (!whatChanged(before, after).includes('attachment')) {
    await store.saveVersion(before);
    const kept = before.media
      ? { ...after, media: before.media, asset: before.asset }
      : newRecord(after);
    await store.saveRecord(kept);
    await downloadMissing(store, source, kept);
    return;
  }
  const { asset } = before;
  if (asset?.status === 'downloaded') {
    const path = store.versionPath(before, asset.path.split('.').at(-1) ?? 'bin');
    const whole = await assetMatches(store.dir, before);
    // A damaged file is kept as well: nothing better can be downloaded any more.
    const kept = await keepOriginal(store, asset.path, path);
    await store.saveVersion({
      ...before,
      asset: {
        ...asset,
        ...(kept ? { path } : {}),
        ...(whole && kept
          ? {}
          : { status: 'error', error: 'MEDIA_MISSING_OR_HASH_MISMATCH' }),
      },
    });
  } else await store.saveVersion(before);
  const record = newRecord(after);
  await store.saveRecord(record);
  if (asset?.status === 'downloaded')
    await unlink(join(store.dir, asset.path)).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        throw error;
    });
  await downloadRecord(store, source, record);
}

/** What happened to one message, from its saved versions. */
export function changesOf(
  record: ArchiveRecord,
  versions: readonly ArchiveRecord[],
): Change[] {
  const states = [...versions, record];
  const edits = states.slice(1).flatMap((after, index): Change[] => {
    const before = states[index];
    if (!before) return [];
    const what = editsOf(before, after);
    if (!what.length) return [];
    const edited = after.raw.editDate;
    return [
      {
        messageId: record.id,
        observedAt: after.observedAt,
        change: 'edited',
        what,
        editedAt:
          typeof edited === 'number' ? new Date(edited * 1000).toISOString() : null,
        ...(what.includes('text') ? { before: before.text, after: after.text } : {}),
      },
    ];
  });
  return record.deletedObservedAt
    ? [
        ...edits,
        { messageId: record.id, observedAt: record.deletedObservedAt, change: 'deleted' },
      ]
    : edits;
}
