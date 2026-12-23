import {
  type ArchiveInput,
  type ArchiveSource,
  archiveInputSchema,
  type Checkpoint,
} from '@stitchgram/shared/archive';
import { withArchiveLock } from './lock';
import { downloadRecord } from './media';
import { ArchiveStore, sourceConflict } from './store';
import { isUnread, newRecord, replaceRecord } from './versions';
import { exportArchive } from './view';

async function checkpointFor(
  store: ArchiveStore,
  source: ArchiveSource,
  options: ArchiveInput,
): Promise<Checkpoint> {
  const existing = await store.checkpoint();
  if (existing) {
    const conflict = await sourceConflict(existing, source);
    if (conflict) throw new Error(conflict);
    if (options.offsetId && existing.startOffsetId !== options.offsetId)
      throw new Error('OFFSET_IS_ONLY_FOR_NEW_ARCHIVE');
    return existing;
  }
  const now = new Date().toISOString();
  const account = await source.account?.();
  const checkpoint: Checkpoint = {
    schemaVersion: 1,
    channel: source.channel,
    ...(account === undefined ? {} : { account }),
    title: source.title,
    createdAt: now,
    updatedAt: now,
    headId: 0,
    offsetId: options.offsetId,
    startOffsetId: options.offsetId,
    historyTotal: null,
    historyExhausted: false,
    messageIds: [],
  };
  await store.saveCheckpoint(checkpoint);
  return checkpoint;
}

async function runArchive(
  source: ArchiveSource,
  options: ArchiveInput,
  signal?: AbortSignal,
) {
  const store = new ArchiveStore(options.dir);
  await store.initialize();
  const checkpoint = await checkpointFor(store, source, options);
  const seen = new Set(checkpoint.messageIds);
  for (const id of checkpoint.messageIds) {
    signal?.throwIfAborted();
    const record = await store.record(id);
    if (!record) throw new Error(`CHECKPOINT_RECORD_MISSING: ${id}`);
    const fresh = isUnread(record)
      ? (await source.read?.([id]))?.messages.find((message) => message.id === id)
      : undefined;
    if (fresh && !isUnread(fresh)) await replaceRecord(store, source, record, fresh);
    else await downloadRecord(store, source, record);
  }
  let tailGroup: string | null = null;
  const tail = checkpoint.messageIds.at(-1);
  if (tail !== undefined) tailGroup = (await store.record(tail))?.groupedId ?? null;
  let stoppedAtLimit = false;
  while (!checkpoint.historyExhausted) {
    signal?.throwIfAborted();
    const atLimit = options.limit > 0 && seen.size >= options.limit;
    if (atLimit && tailGroup === null) break;
    const remaining =
      options.limit === 0
        ? options.pageSize
        : Math.max(1, Math.min(options.pageSize, options.limit - seen.size));
    const page = await source.page(checkpoint.offsetId, remaining, checkpoint.headId);
    checkpoint.historyTotal ??= page.total;
    if (page.messages.length === 0) {
      checkpoint.historyExhausted = true;
      break;
    }
    for (const message of page.messages) {
      signal?.throwIfAborted();
      if (
        options.limit > 0 &&
        seen.size >= options.limit &&
        (tailGroup === null || message.groupedId !== tailGroup)
      ) {
        stoppedAtLimit = true;
        break;
      }
      if (checkpoint.offsetId && message.id >= checkpoint.offsetId)
        throw new Error('HISTORY_CURSOR_DID_NOT_ADVANCE');
      checkpoint.headId = Math.max(checkpoint.headId, message.id);
      const existing = await store.record(message.id);
      const record = existing ?? newRecord(message);
      await store.saveRecord(record);
      await downloadRecord(store, source, record);
      if (!seen.has(message.id)) {
        seen.add(message.id);
        checkpoint.messageIds.push(message.id);
      }
      checkpoint.offsetId = message.id;
      tailGroup = message.groupedId;
      checkpoint.updatedAt = new Date().toISOString();
      await store.saveCheckpoint(checkpoint);
    }
    if (stoppedAtLimit) break;
  }
  checkpoint.updatedAt = new Date().toISOString();
  await store.saveCheckpoint(checkpoint);
  return exportArchive(store, checkpoint);
}

export async function archiveChannel(
  source: ArchiveSource,
  input: unknown,
  signal?: AbortSignal,
) {
  const options = archiveInputSchema.parse(input);
  return withArchiveLock(options.dir, () => runArchive(source, options, signal));
}
