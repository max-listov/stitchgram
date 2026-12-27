import { afterEach, expect, test } from 'bun:test';
import { type Approval, type WindowPlace, windowContract } from '@stitchgram/shared';
import { createClient } from 'stitchkit/http';
import { createServer } from 'stitchkit/server';
import { ActivityStore } from '../activity/store';
import { appWindow } from './window';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const request = (id: string, title: string): Approval => ({
  id,
  key: { id: 'key-1', name: 'Assistant' },
  operation: 'sendMessage',
  chat: { id: '501', title, username: null },
  fields: [],
  messages: [],
  createdAt: 1,
  expiresAt: 2,
  state: 'waiting',
  code: null,
});

function open() {
  const store = new ActivityStore(':memory:');
  const entry = store.begin({
    account: 'main',
    service: 'account',
    operation: 'getMessages',
    action: null,
    kind: 'read',
    transport: 'http',
    principal: 'operator',
    grant: null,
    key: null,
    target: '-1001000000005',
    targetTitle: 'Harbour News',
    items: null,
    client: null,
    process: null,
    mcpClient: 'Assistant',
    address: null,
  });
  const window = appWindow({
    store,
    approvals: () => [request('r-1', 'Nina'), request('r-2', 'Tom')],
  });
  const server = createServer({
    hostname: '127.0.0.1',
    port: 0,
    services: [window.service],
    logging: false,
  });
  cleanups.push(async () => {
    window.close();
    await server.shutdown({ gracePeriodMs: 200, forceTimeoutMs: 200 });
    store.close();
  });
  const client = createClient(windowContract, { baseUrl: server.url.toString() });
  /** The app: it opens what it is asked for, or shows `instead`. */
  async function app(instead?: WindowPlace) {
    const seen: { place: WindowPlace | null; front: boolean }[] = [];
    void (async () => {
      for await (const { request, place, front } of await client.asks()) {
        seen.push({ place, front });
        await client.tell({
          request,
          stands: front ? 'front' : 'behind',
          place: instead ?? place,
          busy: false,
        });
      }
    })().catch(() => {
      // The server closes the stream at the end of the test.
    });
    while ((await client.show({ front: false })).stands === 'closed') await Bun.sleep(5);
    seen.splice(0);
    return seen;
  }
  return { client, window, entry, app };
}
const nowhere = { entry: null, caller: null, request: null };

test('a name leads to one place, and the answer names what is open', async () => {
  const { client, entry, app } = open();
  const seen = await app();
  expect(await client.show({ screen: 'service', front: false })).toEqual({
    stands: 'behind',
    screen: 'service',
    item: null,
  });
  expect(
    (await client.show({ screen: 'activity', item: String(entry), front: false })).item,
  ).toEqual({ id: String(entry), name: 'getMessages · Harbour News' });
  expect(
    (await client.show({ screen: 'activity', item: 'assist', front: false })).item,
  ).toEqual({ id: 'Assistant', name: 'Assistant' });
  expect(await client.show({ screen: 'access', item: 'nina', front: true })).toEqual({
    stands: 'front',
    screen: 'access',
    item: { id: 'r-1', name: 'sendMessage · Nina' },
  });
  expect(seen.map(({ place }) => place)).toEqual([
    { ...nowhere, screen: 'service' },
    { ...nowhere, screen: 'activity', entry },
    { ...nowhere, screen: 'activity', caller: 'Assistant' },
    { ...nowhere, screen: 'access', request: 'r-1' },
  ]);
});

test('what is not there, not clear or not opened is a refusal', async () => {
  const { client, window, app } = open();
  await expect(client.show({ screen: 'service', front: false })).rejects.toMatchObject({
    code: 'APP_NOT_OPEN',
  });
  const seen = await app({ ...nowhere, screen: 'activity' });
  // Both writes come from one key.
  await expect(
    client.show({ screen: 'access', item: 'Assistant', front: false }),
  ).rejects.toMatchObject({ code: 'ITEM_NOT_CLEAR' });
  await expect(
    client.show({ screen: 'activity', item: '999', front: false }),
  ).rejects.toMatchObject({ code: 'ITEM_NOT_FOUND' });
  expect(seen).toEqual([]);
  await expect(window.showRequest('r-2')).rejects.toMatchObject({
    code: 'WINDOW_ELSEWHERE',
  });
  expect(seen).toEqual([
    { place: { ...nowhere, screen: 'access', request: 'r-2' }, front: true },
  ]);
});
