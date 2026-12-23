import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountHeader } from '@stitchgram/shared';
import { SessionRejected } from '../core/session';
import { twoAccounts } from '../testing/fixture-accounts';
import { fixture } from '../testing/fixture-client';
import type { TestStore } from '../testing/store';
import { telegramAccount } from './account';

const forWork = { [accountHeader]: 'work' };
const post = { channel: '@harbour_news', message: 'Hello' };

test('a call reaches only the account that it names, and the main account without a name', async () => {
  await using accounts = await twoAccounts();
  const { clients, send, store } = accounts;
  expect((await send('/sendMessage', post, forWork)).status).toBe(200);
  expect([clients.main.requests.length, clients.work.requests.length]).toEqual([0, 1]);
  expect((await send('/sendMessage', post)).status).toBe(200);
  expect([clients.main.requests.length, clients.work.requests.length]).toEqual([1, 1]);
  expect(
    store
      .list({ limit: 10, changesOnly: true, problemsOnly: false })
      .entries.map(({ account }) => account),
  ).toEqual(['main', 'work']);
  expect(
    store.list({ limit: 10, changesOnly: true, problemsOnly: false, inAccount: 'work' })
      .total,
  ).toBe(1);
});

test('an unknown account is refused, and so are two different names', async () => {
  await using accounts = await twoAccounts();
  const { clients, send, store } = accounts;
  const unknown = await send('/sendMessage', post, { [accountHeader]: 'other' });
  expect([unknown.status, unknown.text.includes('ACCOUNT_UNKNOWN')]).toEqual([404, true]);
  const conflict = await send('/sendMessage?account=main', post, forWork);
  expect([conflict.status, conflict.text.includes('ACCOUNT_CONFLICT')]).toEqual([
    400,
    true,
  ]);
  expect(clients.main.requests.length + clients.work.requests.length).toBe(0);
  expect(
    store.list({ limit: 1, changesOnly: true, problemsOnly: true }).entries[0]?.account,
  ).toBeNull();
});

test('an account that has not connected is refused while the main one works', async () => {
  await using accounts = await twoAccounts({ connectWork: false });
  const { clients, send } = accounts;
  const waiting = await send('/sendMessage', post, forWork);
  expect([waiting.status, waiting.text.includes('ACCOUNT_NOT_READY')]).toEqual([
    503,
    true,
  ]);
  expect((await send('/sendMessage', post)).status).toBe(200);
  expect(clients.work.requests).toHaveLength(0);
});

test('a person allowed in one account is refused in the other', async () => {
  await using accounts = await twoAccounts();
  const { clients, send } = accounts;
  const [nina, sam] = [
    { channel: '@nina_example', message: 'Hi' },
    { channel: '@sam_example', message: 'Hi' },
  ];
  expect((await send('/sendMessage', nina)).status).toBe(200);
  expect((await send('/sendMessage', nina, forWork)).status).toBe(403);
  expect((await send('/sendMessage', sam, forWork)).status).toBe(200);
  expect((await send('/sendMessage', sam)).status).toBe(403);
  expect([clients.main.requests.length, clients.work.requests.length]).toEqual([1, 1]);
});

test('an MCP client can name the account in the address', async () => {
  await using accounts = await twoAccounts();
  const { clients, send } = accounts;
  const call = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'sendMessage', arguments: post },
  };
  const answered = await send('/mcp?account=work', call, {
    'mcp-protocol-version': '2025-11-25',
  });
  expect(answered.status).toBe(200);
  expect([clients.main.requests.length, clients.work.requests.length]).toEqual([0, 1]);
  expect(
    (await send('/mcp?account=other', call, { 'mcp-protocol-version': '2025-11-25' }))
      .text,
  ).toContain('ACCOUNT_UNKNOWN');
});

test('a bot key works only in the account that issued it', async () => {
  await using connected = await twoAccounts();
  const issue = (store: TestStore) =>
    store.issue(
      {
        peer: '512',
        subject: 'runner',
        project: 'example/shop',
        task: 'Buttons',
        durationMinutes: 5,
        maxReads: 5,
        maxWrites: 0,
        allowWrites: false,
        allowMedia: false,
        effectsAcknowledged: true,
      },
      '43',
      'Orders Demo',
      1,
    ).token;
  const token = issue(connected.testStore);
  const status = (send: typeof connected.send, key: string, headers = {}) =>
    send('/test/status', {}, { authorization: `Bearer ${key}`, ...headers });
  expect((await status(connected.send, token)).status).toBe(200);
  const other = await status(connected.send, token, { [accountHeader]: 'main' });
  expect([other.status, other.text.includes('ACCOUNT_CONFLICT')]).toEqual([403, true]);
  expect(
    connected.store.list({ limit: 1, changesOnly: false, problemsOnly: false }).entries[0]
      ?.account,
  ).toBeNull();
  await using waiting = await twoAccounts({ connectWork: false });
  const early = await status(waiting.send, issue(waiting.testStore));
  expect([early.status, early.text.includes('ACCOUNT_NOT_READY')]).toEqual([503, true]);
});

test('the same Telegram user cannot be two accounts', async () => {
  expect(fixture.me.id.toString()).toBe('42');
  const failure = await twoAccounts({ workUser: 42 }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(SessionRejected);
});

test('two accounts cannot write into one event directory', async () => {
  await using accounts = await twoAccounts({ connectWork: false });
  const directory = mkdtempSync(join(tmpdir(), 'stitchgram-events-'));
  const events = (name: string) => {
    const file = join(directory, `${name}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        enabled: true,
        directory: join(directory, 'shared'),
        consumerKey: 'fixture',
        wakeOn: 'all',
        until: '2099-01-01T00:00:00Z',
        sink: { url: 'http://127.0.0.1:9/events', idempotent: true, timeoutMs: 1000 },
        limits: {
          maxPendingEntries: 10,
          maxEntryBytes: 1024,
          maxAttempts: 1,
          retain: 10,
          leaseMs: 1000,
          pollIntervalMs: 100,
          overflow: 'refuse-and-degrade',
        },
      }),
    );
    return telegramAccount({
      files: { ...accounts.account.files, name, eventsFile: file },
      main: false,
      testStore: accounts.testStore,
      claim: accounts.account.claim,
      journal: { store: accounts.store, accounts: () => [] },
      keys: { store: accounts.keyStore, call: async () => undefined },
      createClient: async () => {
        throw new Error('not used');
      },
    });
  };
  try {
    await events('first').eventResources();
    await events('first').eventResources();
    await expect(events('second').eventResources()).rejects.toThrow(
      'Another account already uses the event directory',
    );
  } finally {
    rmSync(directory, { recursive: true });
  }
});
