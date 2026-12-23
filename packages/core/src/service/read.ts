import type { telegramInputs, telegramOutputs } from '@stitchgram/shared';
import { Api, type TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { notUsable } from '../core/errors';
import { messageButtonRows } from '../telegram/buttons';
import { peer } from '../telegram/peer';
import { messageJson } from '../telegram/posts';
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
async function dialogsFor(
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
        messages: messages.filter(Boolean).map(messageJson),
      } satisfies z.infer<typeof telegramOutputs.getMessages>;
    },
    async iterMessages(
      p: z.infer<typeof telegramInputs.iterMessages>,
      signal?: AbortSignal,
    ) {
      const entity = await peer(client, p.channel);
      const forward = p.afterId !== undefined;
      const since = p.since === undefined ? undefined : Date.parse(p.since) / 1000;
      const messages: ReturnType<typeof messageJson>[] = [];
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
        messages.push(messageJson(m));
      }
      const last = messages.at(-1)?.id;
      return {
        ok: true as const,
        messages: forward ? messages : messages.reverse(),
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
      const chats = new Map<string, string>();
      for (const c of result.chats)
        chats.set(String(c.id), 'title' in c ? c.title : String(c.id));
      for (const u of result.users)
        chats.set(
          String(u.id),
          u instanceof Api.User
            ? [u.firstName, u.lastName].filter(Boolean).join(' ') ||
                u.username ||
                String(u.id)
            : String(u.id),
        );
      const messages = withoutServiceChat(result.messages)
        .filter((m) => m instanceof Api.Message)
        .map((m) => {
          const from =
            m.fromId instanceof Api.PeerUser
              ? (chats.get(String(m.fromId.userId)) ?? null)
              : null;
          const peerId =
            m.peerId instanceof Api.PeerChannel
              ? m.peerId.channelId
              : m.peerId instanceof Api.PeerChat
                ? m.peerId.chatId
                : m.peerId.userId;
          return {
            id: m.id,
            date: new Date(m.date * 1000).toISOString(),
            text: m.message,
            from,
            chat: chats.get(String(peerId)) ?? null,
            chatId:
              m.peerId instanceof Api.PeerChannel ? `-100${peerId}` : String(peerId),
            hasMedia: !!m.media,
            mediaType:
              m.media instanceof Api.MessageMediaPhoto
                ? 'photo'
                : m.media instanceof Api.MessageMediaDocument
                  ? 'document'
                  : null,
            replyTo:
              m.replyTo instanceof Api.MessageReplyHeader
                ? (m.replyTo.replyToMsgId ?? null)
                : null,
          };
        });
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
