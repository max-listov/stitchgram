import type { telegramInputs, telegramOutputs } from '@stitchgram/shared';
import { Api, type TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { notUsable } from '../core/errors';
import { messageButtonRows } from '../telegram/buttons';
import { chatMessagesJson, foundMessagesJson } from '../telegram/messages';
import { peer } from '../telegram/peer';
import { openTotal, SERVICE_CHAT, withoutServiceChat } from '../telegram/service-chat';
import type { VisibleChats } from './operations';

const kindFilters = {
  photo: Api.InputMessagesFilterPhotos,
  video: Api.InputMessagesFilterVideo,
  document: Api.InputMessagesFilterDocument,
  voice: Api.InputMessagesFilterVoice,
  audio: Api.InputMessagesFilterMusic,
  link: Api.InputMessagesFilterUrl,
  poll: Api.InputMessagesFilterPoll,
  pinned: Api.InputMessagesFilterPinned,
};

/** The filter comes before the limit: a chat deep in the list must not disappear from a short page. */
export async function dialogsFor(
  client: TelegramClient,
  limit: number,
  visible?: VisibleChats,
  archived?: boolean,
) {
  const found: Awaited<ReturnType<TelegramClient['getDialogs']>> = [];
  // One more than asked: the service chat can be one of them.
  for await (const dialog of client.iterDialogs({
    archived,
    ...(visible ? {} : { limit: limit + 1 }),
  })) {
    const id = String(dialog.id);
    if (id === SERVICE_CHAT || (visible && !visible(id))) continue;
    found.push(dialog);
    if (found.length === limit) break;
  }
  return found;
}

export function readService(client: TelegramClient) {
  return {
    async unreadDialogs(
      p: z.infer<typeof telegramInputs.unreadDialogs>,
      _signal?: AbortSignal,
      visible?: VisibleChats,
    ) {
      const found = await dialogsFor(client, p.limit, visible);
      const dialogs: z.infer<typeof telegramOutputs.unreadDialogs>['dialogs'] = [];
      for (const d of found) {
        if (d.unreadCount <= 0 || (p.personalOnly && !d.isUser)) continue;
        if (d.id === undefined) throw notUsable('INVALID_PROVIDER_RESULT');
        dialogs.push({
          id: String(d.id),
          title: d.name ?? String(d.id),
          kind: d.isUser ? 'private' : d.isChannel && !d.isGroup ? 'channel' : 'group',
          unread: d.unreadCount,
        });
      }
      return { ok: true as const, dialogs };
    },
    async getMessages(p: z.infer<typeof telegramInputs.getMessages>) {
      const entity = await peer(client, p.channel);
      const messages = await client.getMessages(entity, { ids: p.messageIds });
      return {
        ok: true as const,
        messages: await chatMessagesJson(client, entity, messages.filter(Boolean), p.raw),
      } satisfies z.infer<typeof telegramOutputs.getMessages>;
    },
    async iterMessages(
      p: z.infer<typeof telegramInputs.iterMessages>,
      signal?: AbortSignal,
    ) {
      const entity = await peer(client, p.channel);
      const forward = p.afterId !== undefined;
      const since = p.since === undefined ? undefined : Date.parse(p.since) / 1000;
      const found: Api.Message[] = [];
      let reachedSince = false;
      for await (const m of client.iterMessages(entity, {
        limit: p.limit,
        search: p.search,
        offsetId: p.afterId ?? p.offsetId,
        reverse: forward || undefined,
        fromUser: p.from === undefined ? undefined : await peer(client, p.from),
        offsetDate:
          p.until === undefined ? undefined : Math.floor(Date.parse(p.until) / 1000),
        filter: p.kind && new kindFilters[p.kind](),
        topMsgId: p.topicId,
        replyTo: p.commentsOf,
      })) {
        signal?.throwIfAborted();
        if (since !== undefined && m.date < since) {
          reachedSince = true;
          break;
        }
        found.push(m);
      }
      const last = found.at(-1)?.id;
      if (!forward) found.reverse();
      return {
        ok: true as const,
        messages: await chatMessagesJson(client, entity, found, p.raw),
        nextOffsetId: forward || reachedSince ? null : (last ?? null),
        ...(forward ? { nextAfterId: last ?? p.afterId } : {}),
        observedAt: new Date().toISOString(),
      };
    },
    async searchGlobal(p: z.infer<typeof telegramInputs.searchGlobal>) {
      const result = await client.invoke(
        new Api.messages.SearchGlobal({
          q: p.query,
          filter: new Api.InputMessagesFilterEmpty(),
          offsetPeer: new Api.InputPeerEmpty(),
          offsetId: 0,
          offsetRate: 0,
          limit: p.limit,
          minDate: 0,
          maxDate: 0,
        }),
      );
      if (!('messages' in result)) throw notUsable('INVALID_PROVIDER_RESULT');
      const messages = await foundMessagesJson(
        client,
        withoutServiceChat(result.messages).filter((m) => m instanceof Api.Message),
        [...result.users, ...result.chats],
        p.raw,
      );
      return {
        ok: true as const,
        query: p.query,
        total:
          'count' in result ? openTotal(result.count, result.messages) : messages.length,
        returned: messages.length,
        messages,
      };
    },
    async iterDialogs(
      p: z.infer<typeof telegramInputs.iterDialogs>,
      _signal?: AbortSignal,
      visible?: VisibleChats,
    ) {
      const dialogs: z.infer<typeof telegramOutputs.iterDialogs>['dialogs'] = [];
      for (const d of await dialogsFor(client, p.limit, visible, p.archived)) {
        if (d.id === undefined) throw notUsable('INVALID_PROVIDER_RESULT');
        dialogs.push({
          id: String(d.id),
          name: d.name ?? '',
          isChannel: d.isChannel,
          isGroup: d.isGroup,
        });
      }
      return { ok: true as const, dialogs };
    },
    async getButtons(p: z.infer<typeof telegramInputs.getButtons>) {
      const entity = await peer(client, p.channel);
      const m = (await client.getMessages(entity, { ids: [p.messageId] })).at(0);
      if (!m) throw notUsable('MESSAGE_NOT_FOUND');
      const buttons = messageButtonRows(m).map((row) => row.map((button) => button.view));
      return {
        ok: true as const,
        messageId: p.messageId,
        text: m.text.slice(0, 100),
        buttons,
      };
    },
  };
}
