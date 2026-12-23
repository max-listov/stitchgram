import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  jsonDocumentSchema,
  type telegramInputs,
  type telegramOutputs,
} from '@stitchgram/shared';
import { writeFileAtomicSync } from 'stitchkit/files';
import type { Api, TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { readMeta, updateMeta } from '../content/meta';
import { notUsable } from '../core/errors';
import { externalPath } from '../core/paths';
import { peer } from '../telegram/peer';
import { saveMessages, scrapeChannel } from '../telegram/posts';

function normalize(text: string) {
  return (text.split('\n').find((l) => l.trim()) ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\*\*/g, '')
    .trim()
    .toLowerCase();
}
export function contentService(client: TelegramClient) {
  return {
    async downloadMedia(
      p: z.infer<typeof telegramInputs.downloadMedia>,
      signal?: AbortSignal,
    ): Promise<z.infer<typeof telegramOutputs.downloadMedia>> {
      const msgIds = p.messageIds;
      const dir = externalPath(p.dir);
      const entity = await peer(client, p.channel);
      const channelId = String(await client.getPeerId(entity));
      const msgs = await client.getMessages(entity, { ids: msgIds });
      const { media, primary } = await saveMessages(client, dir, msgs, {
        channelId,
        signal,
      });
      return {
        ok: true as const,
        media: media.length,
        files: media,
        dir,
        text: String(primary.text || primary.message || '').slice(0, 100),
      };
    },

    async savePost(
      p: z.infer<typeof telegramInputs.savePost>,
    ): Promise<z.infer<typeof telegramOutputs.savePost>> {
      const postsDir = externalPath(p.dir);
      const msgIds = p.messageIds;
      const entity = await peer(client, p.channel);
      const msgs = await client.getMessages(entity, { ids: msgIds });
      const valid = msgs.filter(Boolean);
      if (valid.length === 0) throw notUsable('MESSAGE_NOT_FOUND');

      const groups = new Map<string, Api.Message[]>();
      const ungrouped: Api.Message[] = [];
      for (const m of valid) {
        const gid = m.groupedId?.toString();
        if (gid) {
          if (!groups.has(gid)) groups.set(gid, []);
          const group = groups.get(gid);
          if (group) group.push(m);
        } else {
          ungrouped.push(m);
        }
      }

      const batches: Api.Message[][] = [];
      const seenGroups = new Set<string>();
      for (const m of valid) {
        const gid = m.groupedId?.toString();
        if (gid) {
          if (seenGroups.has(gid)) continue;
          seenGroups.add(gid);
          const group = groups.get(gid);
          if (group) batches.push(group);
        } else {
          batches.push([m]);
        }
      }

      const channelId = Number(await client.getPeerId(entity));
      const saved: {
        folder: string;
        messageId: number;
        messageIds: number[];
        title: string;
      }[] = [];

      for (const batch of batches) {
        const primary = batch.find((m) => m.text || m.message) || batch[0];
        if (!primary) continue;
        const rawText: string = primary.text || primary.message || '';
        const htmlText = rawText.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
        const title =
          htmlText
            .split('\n')
            .map((l) => l.replace(/<[^>]*>/g, '').trim())
            .find(Boolean) ?? '';
        const folderName =
          title
            .normalize('NFKC')
            .replace(/[/:\\?%*"<>|]/g, ' ')
            .replace(/\s+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 90) || `post_${primary.id}`;

        const folder = `post_${primary.id}_${folderName}`;
        const outDir = join(postsDir, folder);
        if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

        const { media } = await saveMessages(client, outDir, batch, {
          channelId: String(channelId),
        });

        const messageIds = batch.map((m) => m.id);
        const meta = {
          ...jsonDocumentSchema.parse(
            JSON.parse(readFileSync(join(outDir, 'meta.json'), 'utf8')),
          ),
          title,
          text: htmlText,
          media,
          hasMedia: media.length > 0,
          channel: channelId,
          messageId: primary.id,
          messageIds,
        };

        writeFileAtomicSync(
          join(outDir, 'meta.json'),
          `${JSON.stringify(meta, null, 2)}\n`,
        );
        saved.push({ folder, messageId: primary.id, messageIds, title });
      }

      return { ok: true as const, saved };
    },

    async syncMeta(
      p: z.infer<typeof telegramInputs.syncMeta>,
    ): Promise<z.infer<typeof telegramOutputs.syncMeta>> {
      const channelId = String(p.channel);
      const postsDir = externalPath(p.dir);
      const entity = await peer(client, channelId);

      const allMsgs: Api.Message[] = [];
      for await (const m of client.iterMessages(entity, {})) allMsgs.push(m);
      allMsgs.reverse();

      const groups = new Map<string, Api.Message[]>();
      for (const msg of allMsgs) {
        const gid = msg.groupedId?.toString();
        if (gid) {
          if (!groups.has(gid)) groups.set(gid, []);
          const group = groups.get(gid);
          if (group) group.push(msg);
        }
      }

      type ChannelPost = {
        title: string;
        messageId: number;
        messageIds: number[];
      };
      const channelPosts: ChannelPost[] = [];
      const seenGroups = new Set<string>();
      for (const msg of allMsgs) {
        const gid = msg.groupedId?.toString();
        if (gid) {
          if (seenGroups.has(gid)) continue;
          seenGroups.add(gid);
          const group = groups.get(gid);
          if (!group) continue;
          const primary = group.find((m) => m.text) || group[0];
          if (!primary) continue;
          channelPosts.push({
            title: normalize(primary.text ?? ''),
            messageId: primary.id,
            messageIds: group.map((m) => m.id),
          });
        } else if (msg.text) {
          channelPosts.push({
            title: normalize(msg.text),
            messageId: msg.id,
            messageIds: [msg.id],
          });
        }
      }

      const folders = readdirSync(postsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(postsDir, e.name, 'meta.json')))
        .map((e) => e.name);

      const results: {
        folder: string;
        matched: boolean;
        messageId?: number;
      }[] = [];

      for (const folder of folders) {
        const folderDir = join(postsDir, folder);
        const meta = readMeta(folderDir);
        const metaTitle = normalize(meta.text);

        const match = channelPosts.find((cp) => cp.title === metaTitle);
        if (match) {
          updateMeta(folderDir, {
            channel: Number(await client.getPeerId(entity)),
            messageId: match.messageId,
            messageIds: match.messageIds,
          });
          results.push({ folder, matched: true, messageId: match.messageId });
        } else {
          results.push({ folder, matched: false });
        }
      }

      const matched = results.filter((r) => r.matched).length;
      return {
        ok: true as const,
        total: folders.length,
        matched,
        unmatched: results.filter((r) => !r.matched).map((r) => r.folder),
        results,
      };
    },

    async scrapeChannel(
      p: z.infer<typeof telegramInputs.scrapeChannel>,
    ): Promise<z.infer<typeof telegramOutputs.scrapeChannel>> {
      const outDir = externalPath(p.dir);
      const sinceId = p.sinceId;
      const total = await scrapeChannel(client, p.channel, outDir, sinceId);
      return { ok: true as const, total, dir: outDir };
    },
  };
}
