import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { messageSchema } from '@stitchgram/shared';
import type { ArchiveSource } from '@stitchgram/shared/archive';
import { writeFileAtomicSync } from 'stitchkit/files';
import { type Api, type TelegramClient, utils } from 'teleproto';
import { serializeMessage, telegramSource } from '../archive/telegram';
import {
  mergeBatchMeta,
  type PlannedMediaItem,
  preflightMediaTargets,
  readExistingBatchMeta,
  stageAndCommitMediaBatch,
  withDownloadDirLock,
} from '../content/media-batch';
import { postFolderName, postTitle } from '../content/posts';
import { notUsable } from '../core/errors';
import { peer } from './peer';

export interface SaveMessagesOptions {
  readonly channelId?: string;
  readonly signal?: AbortSignal;
}

export function messageJson(m: import('teleproto').Api.Message) {
  const source = serializeMessage(m);
  return messageSchema.parse({
    id: m.id,
    date: new Date(m.date * 1000).toISOString(),
    text: source.text,
    hasMedia: !!m.media,
    mediaType: source.media?.kind ?? null,
    views: m.views,
    forwards: m.forwards,
    replies: m.replies?.replies,
    groupedId: source.groupedId,
    editDate: m.editDate ? new Date(m.editDate * 1000).toISOString() : undefined,
    entities: source.raw.entities ?? [],
    reactions: source.raw.reactions ?? null,
    raw: source.raw,
    observedAt: source.observedAt,
  });
}

export async function saveMessages(
  client: TelegramClient,
  outDir: string,
  messages: Api.Message[],
  options?: SaveMessagesOptions,
): Promise<{ media: string[]; primary: Api.Message }> {
  options?.signal?.throwIfAborted();
  const seenIds = new Set<number>();
  const valid: Api.Message[] = [];
  for (const msg of messages) {
    if (!msg) continue;
    if (!Number.isInteger(msg.id) || msg.id <= 0) {
      throw notUsable('INVALID_PROVIDER_RESULT');
    }
    if (seenIds.has(msg.id)) continue;
    seenIds.add(msg.id);
    valid.push(msg);
  }
  const primary = valid.find((m) => m.text || m.message) || valid[0];
  if (!primary) throw notUsable('MESSAGE_NOT_FOUND');

  const originals: Record<string, unknown>[] = [];
  const planned: (PlannedMediaItem & { readonly message: Api.Message })[] = [];
  for (const msg of valid) {
    const sourceMessage = serializeMessage(msg);
    originals.push(sourceMessage.raw);
    const descriptor = sourceMessage.media;
    if (!descriptor) continue;
    planned.push({
      message: msg,
      messageId: msg.id,
      filename: `${msg.id}.${descriptor.extension}`,
      expectedBytes: descriptor.expectedBytes,
    });
  }

  const channelId = options?.channelId;
  const media = await withDownloadDirLock(outDir, options?.signal, async () => {
    const existingMeta = await readExistingBatchMeta(outDir, channelId);
    await preflightMediaTargets(outDir, planned);

    const sources = new Map<string, ArchiveSource>();
    async function sourceFor(msg: Api.Message): Promise<ArchiveSource> {
      const peerId = channelId ?? utils.getPeerId(msg.peerId);
      const cached = sources.get(peerId);
      if (cached) return cached;
      const created = await telegramSource(client, peerId);
      sources.set(peerId, created);
      return created;
    }

    const byId = new Map(planned.map((entry) => [entry.messageId, entry.message]));
    const savedMedia = await stageAndCommitMediaBatch(
      outDir,
      planned,
      async (item, stagingPath) => {
        const msg = byId.get(item.messageId);
        if (!msg) throw notUsable('INVALID_PROVIDER_RESULT');
        const source = await sourceFor(msg);
        await source.download(item.messageId, stagingPath);
      },
      options?.signal,
    );

    const primaryText = primary.text || primary.message || '';
    const baseMeta: Record<string, unknown> = {
      id: primary.id,
      groupedId: primary.groupedId?.toString(),
      date: new Date((primary.date ?? 0) * 1000).toISOString(),
      title: postTitle(primaryText),
      text: primaryText,
      views: primary.views,
      forwards: primary.forwards,
      replies: primary.replies?.replies,
      editDate: primary.editDate
        ? new Date(primary.editDate * 1000).toISOString()
        : undefined,
    };

    const meta = mergeBatchMeta(existingMeta, {
      channelId,
      baseMeta,
      media: savedMedia,
      originals,
    });

    writeFileAtomicSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
    return savedMedia;
  });

  return { media, primary };
}

export async function scrapeChannel(
  client: TelegramClient,
  channel: unknown,
  outDir: string,
  sinceId?: number,
): Promise<number> {
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  const entity = await peer(client, channel);
  const channelId = String(await client.getPeerId(entity));

  const messages: Api.Message[] = [];
  for await (const msg of client.iterMessages(entity, {})) {
    if (sinceId && msg.id <= sinceId) break;
    messages.push(msg);
  }
  messages.reverse();

  const groups = new Map<string, Api.Message[]>();
  for (const msg of messages) {
    const gid = msg.groupedId?.toString();
    if (!gid) continue;
    if (!groups.has(gid)) groups.set(gid, []);
    const group = groups.get(gid);
    if (group) group.push(msg);
  }

  const ordered: Api.Message[][] = [];
  for (const msg of messages) {
    const gid = msg.groupedId?.toString();
    if (!gid) {
      ordered.push([msg]);
      continue;
    }
    const group = groups.get(gid);
    if (group) {
      ordered.push(group);
      groups.delete(gid);
    }
  }

  let postNum = 0;
  for (const batch of ordered) {
    postNum++;
    const primary = batch.find((m) => m.text) || batch[0];
    await saveMessages(
      client,
      join(outDir, postFolderName(postNum, primary?.text ?? '')),
      batch,
      { channelId },
    );
  }

  return postNum;
}
