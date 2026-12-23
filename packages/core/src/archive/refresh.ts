import type { ArchiveSource, Checkpoint } from '@stitchgram/shared/archive';
import { withArchiveLock } from './lock';
import { downloadMissing, downloadRecord, finishedAsset, MESSAGE_DELETED } from './media';
import { ArchiveStore, sourceConflict } from './store';
import { editsOf, newRecord, replaceRecord, whatChanged } from './versions';
import { exportArchive } from './view';

const BATCH = 100;

/** Compares every saved message with the channel. Only Telegram's explicit answer marks one as deleted. */
async function compareSaved(
  store: ArchiveStore,
  source: ArchiveSource,
  checkpoint: Checkpoint,
  signal?: AbortSignal,
) {
  if (!source.read) throw new Error('ARCHIVE_SOURCE_CANNOT_REFRESH');
  const counts = { checked: 0, edited: 0, deleted: 0, unread: 0 };
  for (let start = 0; start < checkpoint.messageIds.length; start += BATCH) {
    signal?.throwIfAborted();
    const ids = checkpoint.messageIds.slice(start, start + BATCH);
    const answer = await source.read(ids);
    const current = new Map(answer.messages.map((message) => [message.id, message]));
    const deleted = new Set(answer.deleted);
    for (const id of ids) {
      signal?.throwIfAborted();
      const record = await store.record(id);
      if (!record) throw new Error(`CHECKPOINT_RECORD_MISSING: ${id}`);
      const now = current.get(id);
      if (!now && !deleted.has(id)) {
        counts.unread++;
        continue;
      }
      counts.checked++;
      if (!now) {
        if (record.deletedObservedAt) continue;
        counts.deleted++;
        const asset = (await finishedAsset(store.dir, record)) ?? record.asset;
        await store.saveRecord({
          ...record,
          deletedObservedAt: new Date().toISOString(),
          asset:
            asset && asset.status !== 'downloaded'
              ? { ...asset, status: 'unavailable', error: MESSAGE_DELETED }
              : asset,
        });
        continue;
      }
      // The account can lose a chat for a time and see its messages again.
      const { deletedObservedAt, ...seen } = record;
      if (deletedObservedAt) await store.saveRecord(seen);
      if (whatChanged(seen, now).length) {
        if (editsOf(seen, now).length) counts.edited++;
        await replaceRecord(store, source, seen, now);
      } else if (!seen.media && now.media) {
        // Telegram made the preview of a link after the message was saved. The author changed nothing.
        const record = newRecord(now);
        await store.saveRecord(record);
        await downloadRecord(store, source, record);
      } else await downloadMissing(store, source, seen);
    }
  }
  return counts;
}

/**
 * Adds messages published after the snapshot, from the newest down to its head. The place is saved after each one, so an
 * interrupted pass continues. New IDs go to the front: the last ID stays the place where the older history continues.
 */
async function addNew(
  store: ArchiveStore,
  source: ArchiveSource,
  checkpoint: Checkpoint,
  signal?: AbortSignal,
): Promise<number> {
  const started = checkpoint.messageIds.length > 0 || checkpoint.historyExhausted;
  if (checkpoint.startOffsetId !== 0 || !started) return 0;
  const saved = new Set(checkpoint.messageIds);
  const place = checkpoint.catchUp ?? { headId: 0, offsetId: 0 };
  let added = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { messages } = await source.page(place.offsetId, BATCH, 0);
    const fresh = messages.filter(({ id }) => id > checkpoint.headId);
    for (const message of fresh) {
      signal?.throwIfAborted();
      if (place.offsetId && message.id >= place.offsetId)
        throw new Error('HISTORY_CURSOR_DID_NOT_ADVANCE');
      const record = (await store.record(message.id)) ?? newRecord(message);
      await store.saveRecord(record);
      await downloadRecord(store, source, record);
      if (!saved.has(message.id)) {
        saved.add(message.id);
        checkpoint.messageIds.unshift(message.id);
        added++;
      }
      place.headId = Math.max(place.headId, message.id);
      place.offsetId = message.id;
      checkpoint.catchUp = place;
      await store.saveCheckpoint(checkpoint);
    }
    if (!messages.length || fresh.length < messages.length) break;
  }
  checkpoint.headId = Math.max(checkpoint.headId, place.headId);
  delete checkpoint.catchUp;
  return added;
}

/** Brings a saved archive up to date. Earlier versions of edited messages and deleted messages stay in it. */
export async function refreshArchive(
  dir: string,
  source: ArchiveSource,
  signal?: AbortSignal,
) {
  return withArchiveLock(dir, async () => {
    const store = new ArchiveStore(dir);
    const checkpoint = await store.checkpoint();
    if (!checkpoint) throw new Error('ARCHIVE_NOT_FOUND');
    const conflict = await sourceConflict(checkpoint, source);
    if (conflict) throw new Error(conflict);
    const counts = await compareSaved(store, source, checkpoint, signal);
    const added = await addNew(store, source, checkpoint, signal);
    checkpoint.updatedAt = new Date().toISOString();
    await store.saveCheckpoint(checkpoint);
    return { ...(await exportArchive(store, checkpoint)), changes: { ...counts, added } };
  });
}
