import { setTimeout } from 'node:timers/promises';
import type { telegramInputs, telegramOutputs } from '@stitchgram/shared';
import { AppError } from 'stitchkit/contract';
import { Api, type TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { peer } from '../telegram/peer';
import { outboundPeer } from '../telegram/send-policy';
export function copyService(
  client: TelegramClient,
  forward: (
    input: z.infer<typeof telegramInputs.forwardMessages>,
  ) => Promise<z.infer<typeof telegramOutputs.forwardMessages>>,
) {
  return {
    async copyChannel(
      p: z.infer<typeof telegramInputs.copyChannel>,
      signal?: AbortSignal,
    ) {
      await outboundPeer(client, p.to);
      const source = await peer(client, p.from);
      const ids: number[] = [];
      for await (const message of client.iterMessages(source, {
        limit: p.limit || undefined,
        waitTime: 1,
      })) {
        signal?.throwIfAborted();
        if (message instanceof Api.Message && !message.action) ids.push(message.id);
      }
      ids.reverse();
      let forwarded = 0;
      for (let offset = 0; offset < ids.length; offset += 50) {
        signal?.throwIfAborted();
        try {
          await forward({
            from: p.from,
            to: p.to,
            messageIds: ids.slice(offset, offset + 50),
            confirm: true,
            dropAuthor: true,
            dropMediaCaptions: false,
          });
        } catch (error) {
          throw new AppError('COPY_INTERRUPTED', {
            message: 'Copy stopped; inspect destination before repeating',
            status: 409,
            details: {
              total: ids.length,
              forwarded,
              failedBatch: ids.slice(offset, offset + 50),
            },
            cause: error,
            retryable: false,
          });
        }
        forwarded += Math.min(50, ids.length - offset);
        if (offset + 50 < ids.length) await setTimeout(3000, undefined, { signal });
      }
      return { ok: true as const, total: ids.length, forwarded };
    },
  };
}
