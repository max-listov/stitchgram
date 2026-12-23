import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { verificationSchema } from '@stitchgram/shared';
import type { ArchiveRecord, Checkpoint } from '@stitchgram/shared/archive';
import { writeFileAtomic } from 'stitchkit/files';
import { z } from 'zod';
import { assetMatches, MESSAGE_DELETED } from './media';
import { ArchiveStore, atomicJson, optionalJson } from './store';
import { changesOf, replacedAttachments } from './versions';

const receipt = z.looseObject({ sourceSha256: z.string() }).nullable();

async function recordsFor(store: ArchiveStore, checkpoint: Checkpoint) {
  const records: ArchiveRecord[] = [];
  for (const id of checkpoint.messageIds) {
    const record = await store.record(id);
    if (!record) throw new Error(`CHECKPOINT_RECORD_MISSING: ${id}`);
    records.push(record);
  }
  return records;
}

export async function verifyArchive(dir: string) {
  const store = new ArchiveStore(dir);
  const checkpoint = await store.checkpoint();
  if (!checkpoint) throw new Error('ARCHIVE_NOT_FOUND');
  const records = await recordsFor(store, checkpoint);
  const errors: { id: number; error: string }[] = [];
  let media = 0;
  let downloaded = 0;
  let lost = 0;
  for (const record of records) {
    for (const version of replacedAttachments(record, await store.versions(record.id))) {
      if (version.asset?.status !== 'downloaded') lost++;
      else if (!(await assetMatches(dir, version)))
        errors.push({ id: record.id, error: 'EARLIER_MEDIA_MISSING_OR_HASH_MISMATCH' });
    }
    if (!record.media) continue;
    media++;
    if (await assetMatches(dir, record)) downloaded++;
    else if (record.deletedObservedAt && record.asset?.error === MESSAGE_DELETED) lost++;
    else
      errors.push({
        id: record.id,
        error: record.asset?.error ?? 'MEDIA_MISSING_OR_HASH_MISMATCH',
      });
  }
  const result = verificationSchema.parse({
    channel: checkpoint.channel,
    messages: records.length,
    posts: new Set(records.map((record) => record.groupedId ?? String(record.id))).size,
    media,
    downloaded,
    deleted: records.filter((record) => record.deletedObservedAt).length,
    lost,
    historyExhausted: checkpoint.historyExhausted,
    complete:
      checkpoint.historyExhausted &&
      checkpoint.startOffsetId === 0 &&
      !checkpoint.catchUp &&
      errors.length === 0,
    errors,
  });
  return result;
}

export async function exportArchive(store: ArchiveStore, checkpoint: Checkpoint) {
  const records = (await recordsFor(store, checkpoint)).sort((a, b) => a.id - b.id);
  const changes = new Map(
    await Promise.all(
      records.map(
        async (record) =>
          [record.id, changesOf(record, await store.versions(record.id))] as const,
      ),
    ),
  );
  const posts = new Map<string, ArchiveRecord[]>();
  for (const record of records) {
    const key = record.groupedId ?? String(record.id);
    const group = posts.get(key) ?? [];
    group.push(record);
    posts.set(key, group);
  }
  const lines = [
    `# ${checkpoint.title}`,
    '',
    `Snapshot at ${checkpoint.updatedAt}. Channel ${checkpoint.channel}.`,
    '',
    checkpoint.historyExhausted
      ? 'All available history has been scanned. See manifest.json for file status.'
      : 'This snapshot covers a limited range or an unfinished scan.',
    '',
  ];
  for (const group of posts.values()) {
    const primary = group.find((record) => record.text) ?? group.at(0);
    if (!primary) continue;
    const views = typeof primary.raw.views === 'number' ? primary.raw.views : 'unknown';
    lines.push(
      `## ${group.map((record) => record.id).join(', ')}`,
      '',
      `${new Date(primary.date * 1000).toISOString()} · views ${views} · observedAt: ${primary.observedAt}`,
      '',
    );
    for (const record of group) {
      if (record.text) lines.push(record.text, '');
      for (const { change, observedAt, what, before } of changes.get(record.id) ?? []) {
        lines.push(
          change === 'deleted'
            ? `Deleted in Telegram, noticed ${observedAt}.`
            : `Edited (${what?.join(', ')}), noticed ${observedAt}.`,
          '',
        );
        if (before)
          lines.push(
            'Earlier text:',
            '',
            ...before.split('\n').map((line) => `> ${line}`),
            '',
          );
      }
      if (record.asset?.status === 'downloaded') {
        lines.push(
          record.media?.kind === 'photo'
            ? `![Photo ${record.id}](${record.asset.path})`
            : `[${record.media?.kind} ${record.id}](${record.asset.path})`,
          '',
        );
      } else if (record.asset)
        lines.push(
          `Media ${record.id}: ${record.asset.status} — ${record.asset.error ?? 'pending download'}`,
          '',
        );
      for (const [file, label] of [
        [`transcriptions/${record.id}/transcript.txt`, 'Transcript'],
        [`threads/${record.id}/posts.md`, 'Comments'],
      ]) {
        if (!file || !label) continue;
        // After a new attachment the transcript still belongs to the earlier one.
        if (
          label === 'Transcript' &&
          receipt.parse(
            await optionalJson(
              join(store.dir, `transcriptions/${record.id}/receipt.json`),
            ),
          )?.sourceSha256 !== record.asset?.sha256
        )
          continue;
        try {
          await access(join(store.dir, file));
          lines.push(`[${label}](${file})`, '');
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
            throw error;
        }
      }
    }
  }
  await writeFileAtomic(join(store.dir, 'posts.md'), `${lines.join('\n')}\n`, {
    mode: 0o600,
  });
  await writeFileAtomic(
    join(store.dir, 'messages.jsonl'),
    `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
    { mode: 0o600 },
  );
  await writeFileAtomic(
    join(store.dir, 'changes.jsonl'),
    [...changes.values()]
      .flat()
      .sort(
        (a, b) => a.observedAt.localeCompare(b.observedAt) || a.messageId - b.messageId,
      )
      .map((change) => `${JSON.stringify(change)}\n`)
      .join(''),
    { mode: 0o600 },
  );
  const verified = await verifyArchive(store.dir);
  await atomicJson(join(store.dir, 'manifest.json'), {
    ...verified,
    observedAt: new Date().toISOString(),
    source: {
      title: checkpoint.title,
      headId: checkpoint.headId,
      historyTotal: checkpoint.historyTotal,
    },
    files: records.flatMap((record) =>
      record.asset ? [{ messageId: record.id, ...record.asset }] : [],
    ),
  });
  return verified;
}
