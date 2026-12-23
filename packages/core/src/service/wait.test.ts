import { expect, spyOn, test } from 'bun:test';
import { telegramInputs } from '@stitchgram/shared';
import { Api } from 'teleproto';
import { NewMessageEvent } from 'teleproto/events';
import { waitLane } from '../core/wait-lane';
import { fixture, inGroup, offlineClient, textMessage } from '../testing/fixture-client';
import { waitService } from './wait';

const from = (user: Api.User) => new Api.PeerUser({ userId: user.id });

/** `whileReading` runs before Telegram answers with the history. */
function waiting(
  history: Api.Message[] = [],
  whileReading: () => Promise<void> = async () => {},
) {
  const offline = offlineClient((request) =>
    request instanceof Api.messages.GetHistory
      ? whileReading().then(
          () =>
            new Api.messages.Messages({
              messages:
                request.offsetId >= 1_000_000 || history.length === 0
                  ? []
                  : history.splice(0),
              topics: [],
              chats: [fixture.group],
              users: [fixture.friend, fixture.stranger],
            }),
        )
      : undefined,
  );
  const listeners = new Set<CallableFunction>();
  const add = spyOn(offline.client, 'addEventHandler').mockImplementation(
    (listener) => void listeners.add(listener),
  );
  const remove = spyOn(offline.client, 'removeEventHandler').mockImplementation(
    (listener) => void listeners.delete(listener),
  );
  return {
    offline,
    listeners,
    wait: (input: object, signal = new AbortController().signal) =>
      waitService(offline.client).waitForMessage(
        telegramInputs.waitForMessage.parse({ channel: '-100701', ...input }),
        signal,
      ),
    async arrive(message: Api.Message) {
      for (let tries = 0; listeners.size === 0 && tries < 100; tries++)
        await Bun.sleep(1);
      for (const listener of listeners)
        listener(new NewMessageEvent(message, new Api.UpdatesTooLong()));
    },
    async [Symbol.asyncDispose]() {
      add.mockRestore();
      remove.mockRestore();
      await offline[Symbol.asyncDispose]();
    },
  };
}

test('a wait ends with the first matching message and stops listening', async () => {
  await using chat = waiting();
  const result = chat.wait({ from: 'nina_example', contains: 'READY' });
  await chat.arrive(textMessage(1, inGroup, 'ready', { fromId: from(fixture.stranger) }));
  await chat.arrive(textMessage(2, inGroup, 'not yet', { fromId: from(fixture.friend) }));
  await chat.arrive(
    textMessage(3, new Api.PeerChannel({ channelId: fixture.channel.id }), 'ready', {
      fromId: from(fixture.friend),
    }),
  );
  await chat.arrive(
    textMessage(4, inGroup, 'ready', { fromId: from(fixture.friend), out: true }),
  );
  expect(chat.listeners.size).toBe(1);
  await chat.arrive(
    textMessage(5, inGroup, 'It is ready', { fromId: from(fixture.friend) }),
  );
  expect((await result).message).toMatchObject({ id: 5, text: 'It is ready' });
  expect(chat.listeners.size).toBe(0);
});

test('a message that came before the wait is found by afterId', async () => {
  await using chat = waiting([
    textMessage(12, inGroup, 'answer', { fromId: from(fixture.friend) }),
    textMessage(11, inGroup, 'own', { out: true, fromId: from(fixture.me) }),
  ]);
  expect((await chat.wait({ afterId: 10 })).message).toMatchObject({ id: 12 });
  expect(chat.listeners.size).toBe(0);
});

test('a message that arrives while the history is read does not hide an earlier one', async () => {
  const late = textMessage(13, inGroup, 'second', { fromId: from(fixture.friend) });
  await using chat = waiting(
    [textMessage(12, inGroup, 'first', { fromId: from(fixture.friend) })],
    () => chat.arrive(late),
  );
  expect((await chat.wait({ afterId: 10 })).message).toMatchObject({
    id: 12,
    text: 'first',
  });
  expect((await chat.wait({ afterId: 12 })).message).toMatchObject({ id: 13 });
});

test('a history that takes longer than the wait still gives its message', async () => {
  await using chat = waiting(
    [textMessage(12, inGroup, 'answer', { fromId: from(fixture.friend) })],
    () => Bun.sleep(1_050),
  );
  expect((await chat.wait({ afterId: 10, timeoutSeconds: 1 })).message).toMatchObject({
    id: 12,
  });
  expect(chat.listeners.size).toBe(0);
});

test('a wait without an answer returns null, and a stop ends it at once', async () => {
  await using chat = waiting();
  const started = Date.now();
  expect(await chat.wait({ timeoutSeconds: 1 })).toEqual({ ok: true, message: null });
  expect(Date.now() - started).toBeGreaterThanOrEqual(990);
  const stop = new AbortController();
  const result = chat.wait({}, stop.signal);
  setTimeout(() => stop.abort(new Error('stopped')), 5);
  await expect(result).rejects.toThrow('stopped');
  expect(chat.listeners.size).toBe(0);
  expect(
    telegramInputs.waitForMessage.safeParse({ channel: 'x', timeoutSeconds: 61 }).success,
  ).toBe(false);
});

test('the lane bounds waits, and closing it ends them', async () => {
  const lane = waitLane(1);
  const forever = (signal: AbortSignal) =>
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
  const held = lane.run(forever);
  await expect(lane.run(async () => 1)).rejects.toMatchObject({
    code: 'APPLICATION_NOT_ACCEPTING',
    retryable: true,
  });
  lane.close();
  await expect(held).rejects.toMatchObject({ code: 'APPLICATION_NOT_ACCEPTING' });
  await expect(lane.run(async () => 1)).rejects.toMatchObject({ status: 503 });
  lane.open();
  expect(await lane.run(async () => 1)).toBe(1);
  const caller = new AbortController();
  const own = lane.run(forever, caller.signal);
  caller.abort(new Error('left'));
  await expect(own).rejects.toThrow('left');
});
