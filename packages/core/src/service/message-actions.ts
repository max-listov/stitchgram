import { Api, type TelegramClient } from 'teleproto';
import { isChannel, requireOwnMessages } from '../telegram/chat';
import { invokeTelegramEffect } from '../telegram/effect';
import { peer } from '../telegram/peer';
import { outboundPeer } from '../telegram/send-policy';
import type { OperationsOf } from './operations';

export function messageActionService(
  client: TelegramClient,
): OperationsOf<'react' | 'pinMessage' | 'markRead'> {
  return {
    /** The other side sees a reaction and a pinned message, so both follow the reply policy. */
    async react(p) {
      const entity = await outboundPeer(client, p.channel);
      await requireOwnMessages(client, entity, [p.messageId]);
      await invokeTelegramEffect(
        client,
        new Api.messages.SendReaction({
          peer: await client.getInputEntity(entity),
          msgId: p.messageId,
          reaction:
            p.emoji === null ? [] : [new Api.ReactionEmoji({ emoticon: p.emoji })],
        }),
      );
      return { ok: true, messageId: p.messageId };
    },
    async pinMessage(p) {
      const entity = await outboundPeer(client, p.channel);
      await requireOwnMessages(client, entity, [p.messageId]);
      await invokeTelegramEffect(
        client,
        new Api.messages.UpdatePinnedMessage({
          peer: await client.getInputEntity(entity),
          id: p.messageId,
          silent: true,
          unpin: !p.pinned || undefined,
        }),
      );
      return { ok: true, messageId: p.messageId };
    },
    async markRead(p) {
      const entity = await peer(client, p.channel);
      const input = await client.getInputEntity(entity);
      const maxId = p.untilId ?? 0;
      if (p.topicId !== undefined)
        await invokeTelegramEffect(
          client,
          new Api.messages.ReadDiscussion({
            peer: input,
            msgId: p.topicId,
            readMaxId: maxId,
          }),
        );
      else if (isChannel(entity))
        await invokeTelegramEffect(
          client,
          new Api.channels.ReadHistory({ channel: input, maxId }),
        );
      else
        await invokeTelegramEffect(
          client,
          new Api.messages.ReadHistory({ peer: input, maxId }),
        );
      return { ok: true };
    },
  };
}
