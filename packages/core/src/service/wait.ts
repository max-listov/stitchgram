import { AppError } from 'stitchkit/contract';
import { Api, type TelegramClient, utils } from 'teleproto';
import { NewMessage, type NewMessageEvent } from 'teleproto/events';
import { chatMessagesJson } from '../telegram/messages';
import { peer } from '../telegram/peer';
import type { Operations } from './operations';

/** An answer can arrive between a send and the wait. This many later messages are checked first. */
const MISSED = 1_000;
/** The history can take longer than a short wait. With the longest wait this stays under the 75 seconds of the clients. */
const HISTORY_GRACE_MS = 10_000;

export function waitService(client: TelegramClient): Pick<Operations, 'waitForMessage'> {
  return {
    async waitForMessage(p, signal) {
      const entity = await peer(client, p.channel);
      const chat = utils.getPeerId(entity);
      const sender =
        p.from === undefined ? undefined : utils.getPeerId(await peer(client, p.from));
      const text = p.contains?.toLowerCase();
      const wanted = (message: Api.Message) =>
        !message.out &&
        (sender === undefined || String(message.senderId) === sender) &&
        (text === undefined || message.message.toLowerCase().includes(text));
      const answer = async (message: Api.Message) => {
        // An update can come without a description of its sender.
        await message.getSender();
        const [described = null] = await chatMessagesJson(
          client,
          entity,
          [message],
          p.raw,
        );
        return { ok: true as const, message: described };
      };
      signal.throwIfAborted();
      const arrived = Promise.withResolvers<Api.Message>();
      const live: Api.Message[] = [];
      const event = new NewMessage({ incoming: true });
      const listen = ({ message }: NewMessageEvent) => {
        if (
          message instanceof Api.Message &&
          utils.getPeerId(message.peerId) === chat &&
          wanted(message)
        ) {
          live.push(message);
          arrived.resolve(message);
        }
      };
      const stopped = Promise.withResolvers<never>();
      const stop = () => stopped.reject(signal.reason);
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const after = <T>(ms: number, value: T) =>
        new Promise<T>((resolve) => timers.add(setTimeout(resolve, ms, value)));
      const deadline = after(p.timeoutSeconds * 1000, null);
      let reading = true;
      async function missed(afterId: number): Promise<Api.Message | null> {
        for await (const message of client.iterMessages(entity, {
          reverse: true,
          offsetId: afterId,
          limit: MISSED,
        })) {
          if (!reading) break;
          if (message instanceof Api.Message && wanted(message)) return message;
        }
        return null;
      }
      signal.addEventListener('abort', stop, { once: true });
      // The listener starts before the history is read, so no message falls between them.
      client.addEventHandler(listen, event);
      try {
        if (p.afterId !== undefined) {
          const found = await Promise.race([
            missed(p.afterId),
            stopped.promise,
            after(p.timeoutSeconds * 1000 + HISTORY_GRACE_MS, 'late' as const),
          ]);
          // null would tell the caller that no message came.
          if (found === 'late')
            throw new AppError('REQUEST_TIMEOUT', {
              message: 'Telegram did not return the earlier messages in time',
              status: 408,
              retryable: true,
            });
          // A newer message can arrive while the history is read. The caller continues from the first one and loses nothing.
          const [first] = [...(found ? [found] : []), ...live].sort(
            (a, b) => a.id - b.id,
          );
          if (first) return answer(first);
        }
        const message = await Promise.race([arrived.promise, deadline, stopped.promise]);
        return message ? answer(message) : { ok: true, message: null };
      } finally {
        reading = false;
        for (const timer of timers) clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        client.removeEventHandler(listen, event);
        stopped.promise.catch(() => {
          // The stop can come when nothing waits for it any more.
        });
      }
    },
  };
}
