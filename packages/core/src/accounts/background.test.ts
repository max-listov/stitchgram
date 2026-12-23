import { expect, test } from 'bun:test';
import { createTelegramApplication } from '../core/application';
import { SessionRejected } from '../core/session';
import { backgroundAccount } from './background';

const client = { async destroy() {} };
const application = (connect: () => Promise<typeof client>) =>
  createTelegramApplication({ connect }).app;

async function until(check: () => boolean) {
  for (let turn = 0; turn < 200 && !check(); turn++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

test('a connection that never answers keeps the account connecting and ends on a stop', async () => {
  const account = backgroundAccount({
    name: 'work',
    create: async (signal) =>
      application(
        () =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          ),
      ),
  });
  account.start();
  await Bun.sleep(20);
  expect(account.state()).toBe('connecting');
  await account.stop();
});

test('a failed start is repeated with a new application until it succeeds', async () => {
  let attempts = 0;
  const account = backgroundAccount({
    name: 'work',
    pauseMs: 1,
    create: async () =>
      application(async () => {
        if (++attempts < 3) throw new Error('no network');
        return client;
      }),
  });
  account.start();
  await until(() => account.state() === 'ready');
  expect(attempts).toBe(3);
  expect(account.problem()).toBeNull();
  await account.stop();
});

test('a session that only the operator can repair is tried once', async () => {
  let attempts = 0;
  const account = backgroundAccount({
    name: 'work',
    pauseMs: 1,
    create: async () =>
      application(async () => {
        attempts++;
        throw new SessionRejected('SESSION_SIGNED_OUT', 'signed out');
      }),
  });
  account.start();
  await until(() => account.state() === 'failed');
  await Bun.sleep(30);
  expect(attempts).toBe(1);
  expect(account.problem()).toBe('SESSION_SIGNED_OUT');
  await account.stop();
});
