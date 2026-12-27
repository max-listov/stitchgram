import { existsSync } from 'node:fs';
import { AppError } from 'stitchkit/contract';
import { Api, type TelegramClient, utils } from 'teleproto';
import { describePeer } from '../activity/telegram-peers';
import { HttpError, notUsable, refusal } from '../core/errors';
import { externalPath } from '../core/paths';
import { requireOwnMessages } from '../telegram/chat';
import { invokeTelegramEffect } from '../telegram/effect';
import { chatMessagesJson } from '../telegram/messages';
import { peer } from '../telegram/peer';
import { outboundPeer } from '../telegram/send-policy';
import type { OperationInput, OperationsOf } from './operations';

export interface NormalizedBatchItem {
  channel: string | number;
  message: string;
  parseMode?: 'html' | 'markdown';
  replyTo?: number;
  topicId?: number;
  silent: boolean;
  scheduleAt?: string;
  linkPreview: boolean;
}

/** Expands `channels + message` or `items` into uniform per-recipient entries. */
export function normalizeBatchMessages(
  p: OperationInput<'sendMessages'>,
): NormalizedBatchItem[] {
  if (p.channels) {
    const text = p.message ?? '';
    return p.channels.map((channel) => ({
      channel,
      message: text,
      parseMode: p.parseMode,
      silent: p.silent,
      scheduleAt: p.scheduleAt,
      linkPreview: p.linkPreview,
    }));
  }
  return (p.items ?? []).map((item) => ({
    channel: item.channel,
    message: item.message ?? p.message ?? '',
    parseMode: item.parseMode ?? p.parseMode,
    replyTo: item.replyTo,
    topicId: item.topicId,
    silent: item.silent || p.silent,
    scheduleAt: item.scheduleAt ?? p.scheduleAt,
    linkPreview: item.linkPreview ?? p.linkPreview,
  }));
}

/** Telegram refuses a time in the past by sending at once, which the caller did not ask for. */
export function scheduleSeconds(at: string | undefined, now = Date.now()) {
  if (at === undefined) return undefined;
  const time = Date.parse(at);
  if (time <= now + 10_000) throw refusal('scheduleAt must be at least 10 seconds ahead');
  return Math.floor(time / 1000);
}
function deliveryOf(
  p: Pick<OperationInput<'sendMessage'>, 'replyTo' | 'topicId' | 'silent' | 'scheduleAt'>,
) {
  const scheduled = scheduleSeconds(p.scheduleAt);
  return {
    options: { replyTo: p.replyTo, topMsgId: p.topicId, silent: p.silent || undefined },
    scheduled,
    receipt:
      scheduled === undefined
        ? {}
        : { scheduledFor: new Date(scheduled * 1000).toISOString() },
  };
}
function existingFile(path: string) {
  const file = externalPath(path);
  if (!existsSync(file)) throw notUsable('FILE_NOT_FOUND');
  return file;
}
const fileKinds = {
  auto: {},
  document: { forceDocument: true },
  voice: { voiceNote: true },
  videoNote: { videoNote: true },
};
const idsOf = (sent: Api.Message | Api.Message[]) =>
  (Array.isArray(sent) ? sent : [sent]).map(({ id }) => id);

export function sendService(
  client: TelegramClient,
): OperationsOf<
  | 'sendMessage'
  | 'sendMessages'
  | 'sendFile'
  | 'sendAlbum'
  | 'sendPoll'
  | 'saveDraft'
  | 'listScheduled'
  | 'deleteScheduled'
> {
  /** Telegram quotes the named message. One of another chat would be shown here. Without a reply the topic is that message. */
  async function destination(
    p: Pick<OperationInput<'sendMessage'>, 'channel' | 'replyTo' | 'topicId'>,
  ) {
    const entity = await outboundPeer(client, p.channel);
    const quoted = [p.replyTo, p.topicId].filter((id) => id !== undefined);
    if (quoted.length) await requireOwnMessages(client, entity, quoted);
    return entity;
  }
  return {
    async sendMessage(p) {
      const { options, scheduled, receipt } = deliveryOf(p);
      const entity = await destination(p);
      const sent = await client.sendMessage(entity, {
        message: p.message,
        parseMode: p.parseMode ?? 'html',
        ...options,
        schedule: scheduled,
        linkPreview: p.linkPreview,
        commentTo: p.commentOn,
      });
      // A comment is a message of the discussion group. The same ID in the channel is another message.
      return {
        ok: true,
        messageId: sent.id,
        ...receipt,
        ...(p.commentOn === undefined ? {} : { chatId: utils.getPeerId(sent.peerId) }),
      };
    },
    async sendMessages(p, signal?: AbortSignal) {
      const items = normalizeBatchMessages(p);
      const results: Array<{
        channel: string;
        title: string;
        username: string | null;
        status: 'sent' | 'failed';
        messageId?: number;
        scheduledFor?: string;
        code?: string;
        error?: string;
      }> = [];
      let sent = 0;
      let failed = 0;
      for (const item of items) {
        signal?.throwIfAborted();
        const fallback = String(item.channel);
        try {
          const { options, scheduled, receipt } = deliveryOf(item);
          const entity = await destination(item);
          const peerId = utils.getPeerId(entity);
          const described = describePeer(peerId, undefined, entity);
          const message = await client.sendMessage(entity, {
            message: item.message,
            parseMode: item.parseMode ?? 'html',
            ...options,
            schedule: scheduled,
            linkPreview: item.linkPreview,
          });
          sent += 1;
          results.push({
            channel: described?.id ?? peerId,
            title: described?.title ?? peerId,
            username: described?.username ?? null,
            status: 'sent',
            messageId: message.id,
            ...receipt,
          });
        } catch (error) {
          failed += 1;
          const code =
            error instanceof HttpError || AppError.is(error)
              ? error.code
              : 'TELEGRAM_WRITE_REFUSED';
          const message = error instanceof Error ? error.message : String(error);
          results.push({
            channel: fallback,
            title: fallback,
            username: null,
            status: 'failed',
            code,
            error: message,
          });
        }
      }
      return { ok: failed === 0, sent, failed, results };
    },
    async sendFile(p) {
      const { options, scheduled, receipt } = deliveryOf(p);
      const file = existingFile(p.file);
      const entity = await destination(p);
      const messageIds = idsOf(
        await client.sendFile(entity, {
          file,
          caption: p.caption ?? '',
          parseMode: p.parseMode ?? 'html',
          ...options,
          scheduleDate: scheduled,
          ...fileKinds[p.as],
        }),
      );
      return { ok: true, messageIds, ...receipt };
    },
    async sendAlbum(p) {
      const { options, scheduled, receipt } = deliveryOf(p);
      const files = p.files.map(existingFile);
      const entity = await destination(p);
      const messageIds = idsOf(
        await client.sendFile(entity, {
          file: files,
          caption: p.caption ?? '',
          parseMode: p.parseMode ?? 'html',
          ...options,
          scheduleDate: scheduled,
        }),
      );
      return { ok: true, messageIds, ...receipt };
    },
    async sendPoll(p) {
      const { options, scheduled, receipt } = deliveryOf(p);
      const entity = await destination(p);
      const sent = await client.sendPoll(
        entity,
        {
          question: p.question,
          answers: p.options,
          multipleChoice: p.multipleChoice || undefined,
          publicVoters: !p.anonymous || undefined,
          ...(p.correctOption === undefined
            ? {}
            : { quiz: true, correctAnswers: p.correctOption }),
        },
        { ...options, scheduleDate: scheduled },
      );
      return { ok: true, messageId: sent.id, ...receipt };
    },
    async saveDraft(p) {
      const entity = await peer(client, p.channel);
      if (p.replyTo !== undefined) await requireOwnMessages(client, entity, [p.replyTo]);
      await client.saveDraft(entity, {
        message: p.message,
        parseMode: p.parseMode ?? 'html',
        replyTo: p.replyTo,
      });
      return { ok: true };
    },
    async listScheduled(p) {
      const entity = await peer(client, p.channel);
      const messages = await client.getScheduledMessages(entity);
      return {
        ok: true,
        messages: await chatMessagesJson(client, entity, messages, p.raw),
      };
    },
    async deleteScheduled(p) {
      const inputPeer = await client.getInputEntity(await peer(client, p.channel));
      await invokeTelegramEffect(
        client,
        new Api.messages.DeleteScheduledMessages({ peer: inputPeer, id: p.messageIds }),
      );
      return { ok: true, deleted: p.messageIds };
    },
  };
}
