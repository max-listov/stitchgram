import { existsSync } from 'node:fs';
import type { telegramInputs, telegramOutputs } from '@stitchgram/shared';
import { Api, type TelegramClient } from 'teleproto';
import { z } from 'zod';
import { notUsable } from '../core/errors';
import { externalPath } from '../core/paths';
import { messageButtonRows, selectMessageButton } from '../telegram/buttons';
import { requireOwnMessages } from '../telegram/chat';
import { invokeTelegramEffect } from '../telegram/effect';
import { peer } from '../telegram/peer';
import { outboundPeer } from '../telegram/send-policy';

const MAX_DELETE_COUNT = 50;
export function mutationService(client: TelegramClient) {
  return {
    async editMessage(
      p: z.infer<typeof telegramInputs.editMessage>,
    ): Promise<z.infer<typeof telegramOutputs.editMessage>> {
      const entity = await outboundPeer(client, p.channel);
      const msgId = p.messageId;
      const file = p.file ? externalPath(p.file) : undefined;
      if (file && !existsSync(file)) throw notUsable('FILE_NOT_FOUND');
      await requireOwnMessages(client, entity, [msgId]);
      const r = await client.editMessage(entity, {
        message: msgId,
        text: p.text,
        parseMode: p.parseMode ?? 'html',
        file,
      });
      return { ok: true, messageId: r.id };
    },

    async deleteMessages(
      p: z.infer<typeof telegramInputs.deleteMessages>,
    ): Promise<z.infer<typeof telegramOutputs.deleteMessages>> {
      const msgIds = p.messageIds;
      if (msgIds.length > MAX_DELETE_COUNT) {
        throw notUsable('TOO_MANY_MESSAGES');
      }
      const entity = await peer(client, p.channel);
      await requireOwnMessages(client, entity, msgIds);
      await client.deleteMessages(entity, msgIds, {
        revoke: p.revoke !== false,
      });
      return { ok: true, deleted: msgIds };
    },

    async forwardMessages(
      p: z.infer<typeof telegramInputs.forwardMessages>,
    ): Promise<z.infer<typeof telegramOutputs.forwardMessages>> {
      const msgIds = p.messageIds;
      const to = await outboundPeer(client, p.to);
      const from = await peer(client, p.from);
      await requireOwnMessages(client, from, msgIds);
      const dropAuthor = p.dropAuthor === true;
      const dropCaptions = p.dropMediaCaptions === true;

      await invokeTelegramEffect(
        client,
        new Api.messages.ForwardMessages({
          fromPeer: from,
          toPeer: to,
          id: msgIds,
          dropAuthor,
          dropMediaCaptions: dropCaptions,
        }),
      );
      return { ok: true, forwarded: msgIds, dropAuthor };
    },

    async clickButton(
      p: z.infer<typeof telegramInputs.clickButton>,
      signal?: AbortSignal,
    ): Promise<z.infer<typeof telegramOutputs.clickButton>> {
      const entity = await outboundPeer(client, p.channel);
      const msgId = p.messageId;
      const msgs = await client.getMessages(entity, { ids: [msgId] });
      const m = msgs[0];
      if (!m) throw notUsable('MESSAGE_NOT_FOUND');

      const selected = selectMessageButton(messageButtonRows(m), p);
      if (p.fingerprint !== undefined && p.fingerprint !== selected.view.fingerprint)
        throw notUsable('BUTTON_CHANGED');
      signal?.throwIfAborted();
      if (selected.view.kind === 'url' && selected.view.url)
        return {
          ok: true,
          messageId: msgId,
          result: { navigation: { url: selected.view.url } },
        };
      const type = selected.button.type;
      if (
        selected.view.kind !== 'callback' ||
        !(type instanceof Api.InlineButtonTypeCallback)
      )
        throw notUsable('BUTTON_NOT_SUPPORTED');
      const inputPeer = await client.getInputEntity(entity);
      signal?.throwIfAborted();
      const result = await invokeTelegramEffect(
        client,
        new Api.messages.GetBotCallbackAnswer({
          peer: inputPeer,
          msgId,
          data: type.data,
        }),
        signal,
      );
      return {
        ok: true,
        messageId: msgId,
        result: z.json().parse(JSON.parse(JSON.stringify(result))),
      };
    },
  };
}
