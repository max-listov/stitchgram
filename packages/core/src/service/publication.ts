import { join } from 'node:path';
import type { telegramInputs, telegramOutputs } from '@stitchgram/shared';
import type { TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { readMeta, writePublishEvent } from '../content/meta';
import { notUsable } from '../core/errors';
import { externalPath } from '../core/paths';
import { requireOwnMessages } from '../telegram/chat';
import { outboundPeer } from '../telegram/send-policy';

const TELEGRAM_CAPTION_LIMIT = 1024;
export function publicationService(client: TelegramClient) {
  return {
    async sendFolder(
      p: z.infer<typeof telegramInputs.sendFolder>,
    ): Promise<z.infer<typeof telegramOutputs.sendFolder>> {
      const dir = externalPath(p.dir);
      const meta = readMeta(dir);
      const entity = await outboundPeer(client, p.channel);
      const parseMode = p.parseMode ?? meta.parseMode;
      let messageIds: number[];
      let textMode: 'caption' | 'text_only' | 'media_only';

      if (meta.media.length > 0) {
        if (meta.text.length > TELEGRAM_CAPTION_LIMIT) {
          throw notUsable('CAPTION_TOO_LONG');
        }

        const r = await client.sendFile(entity, {
          file: meta.media.map((f) => join(dir, f)),
          caption: meta.text,
          parseMode,
        });
        messageIds = Array.isArray(r) ? r.map((x) => x.id) : [r.id];
        textMode = meta.text.trim() ? 'caption' : 'media_only';
      } else {
        const r = await client.sendMessage(entity, {
          message: meta.text,
          parseMode,
        });
        messageIds = [r.id];
        textMode = 'text_only';
      }

      const event = {
        action: 'sendFolder',
        channel: String(p.channel),
        messageIds,
        title: meta.title,
        media: meta.media,
        textMode,
        at: new Date().toISOString(),
      };
      writePublishEvent(dir, event);
      return { ok: true, ...event };
    },

    async editFolder(
      p: z.infer<typeof telegramInputs.editFolder>,
    ): Promise<z.infer<typeof telegramOutputs.editFolder>> {
      const dir = externalPath(p.dir);
      const meta = readMeta(dir);

      if (meta.media.length > 0 && meta.text.length > TELEGRAM_CAPTION_LIMIT) {
        throw notUsable('CAPTION_TOO_LONG');
      }

      const channelId = p.channel ?? meta.channel;
      if (channelId === undefined) throw notUsable('CHANNEL_MISSING');

      const entity = await outboundPeer(client, channelId);

      const msgId = p.messageId ?? meta.messageId;
      if (!msgId) throw notUsable('MESSAGE_ID_MISSING');
      await requireOwnMessages(client, entity, [msgId]);

      const r = await client.editMessage(entity, {
        message: msgId,
        text: meta.text,
        parseMode: p.parseMode ?? meta.parseMode,
      });

      const ch = String(channelId);
      const event = {
        action: 'editFolder',
        channel: ch,
        messageIds: [r.id],
        title: meta.title,
        at: new Date().toISOString(),
      };
      writePublishEvent(dir, event);
      return { ok: true, ...event };
    },
  };
}
