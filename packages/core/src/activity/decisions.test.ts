import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatKeyStore } from '../access/key-store';
import { twoAccounts } from '../testing/fixture-accounts';
import { followDecisions } from './decisions';
import { type ActivityStart, ActivityStore } from './store';

const HOUR = 60 * 60_000;
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const write: ActivityStart = {
  account: 'main',
  service: 'account',
  operation: 'sendMessage',
  action: null,
  kind: 'effect',
  transport: 'http',
  principal: 'key',
  grant: null,
  key: { id: 'key', name: 'Support' },
  target: '501',
  targetTitle: 'Nina',
  items: null,
  client: null,
  process: null,
  mcpClient: null,
  address: null,
};

/** The two stores of one service, which can start again on the same files. */
function service() {
  const root = mkdtempSync(join(tmpdir(), 'stitchgram-decisions-'));
  const time = { now: 1_000_000 };
  const start = () => {
    const store = new ActivityStore(join(root, 'activity.sqlite'), () => time.now);
    const keys = new ChatKeyStore(join(root, 'access.sqlite'), () => time.now);
    followDecisions(store, keys);
    return { store, keys };
  };
  let now = start();
  const stop = () => {
    now.store.close();
    now.keys.close();
  };
  cleanups.push(() => {
    stop();
    rmSync(root, { recursive: true });
  });
  const { key } = now.keys.issue(
    {
      name: 'Support',
      chats: null,
      writing: 'ask',
      durationMinutes: null,
      maxReads: null,
      maxWrites: null,
    },
    '42',
  );
  return {
    time,
    key,
    get store() {
      return now.store;
    },
    get keys() {
      return now.keys;
    },
    restart(after = 0) {
      stop();
      time.now += after;
      now = start();
    },
    ask() {
      const id = now.store.begin(write);
      const request = now.keys.ask(key.id, {
        operation: 'sendMessage',
        chat: { id: '501', title: 'Nina', username: null },
        input: { message: 'Hello' },
        fields: [],
        messages: [],
        conversation: 'one',
      }).id;
      now.store.finish(id, { outcome: 'refused', code: 'APPROVAL_REQUIRED', request });
      return { id, request };
    },
  };
}

test('an allowed write has the time of the decision and its own end, also after a restart', () => {
  const held = service();
  const { id, request } = held.ask();
  expect(held.store.asked(id)).toMatchObject({ state: 'waiting', at: null });
  held.time.now += 10;
  held.keys.decide(request, true);
  const at = held.time.now;
  expect(held.store.asked(id)).toEqual({
    state: 'allowed',
    at,
    outcome: 'running',
    code: null,
  });
  held.time.now += 10;
  held.keys.finish(request, { state: 'succeeded', code: null });
  const ended = { state: 'allowed', at, outcome: 'succeeded', code: null } as const;
  expect(held.store.asked(id)).toEqual(ended);
  expect(held.store.openRequests()).toEqual([]);
  // The request is deleted after a week. The journal keeps the decision.
  held.restart(8 * 24 * HOUR);
  expect(held.keys.decision(request)).toBeNull();
  expect(held.store.asked(id)).toEqual(ended);
  // The call itself was refused, and the write has a record of its own.
  expect(held.store.get(id)).toMatchObject({ outcome: 'refused' });
});

test('a write that is not allowed says why', () => {
  const held = service();
  const ends = {
    denied: (request: string) => held.keys.decide(request, false),
    withdrawn: (request: string) => held.keys.withdraw(held.key.id, request),
  };
  for (const [state, end] of Object.entries(ends)) {
    const { id, request } = held.ask();
    end(request);
    expect(held.store.asked(id)).toMatchObject({
      state,
      at: held.time.now,
      outcome: 'refused',
      code: state === 'denied' ? 'OWNER_DENIED' : 'WITHDRAWN',
    });
  }
  const { id } = held.ask();
  held.keys.revoke(held.key.id);
  expect(held.store.asked(id)).toMatchObject({ state: 'expired', code: 'KEY_REVOKED' });
  expect(held.store.openRequests()).toEqual([]);
});

test('a write that expired while the service was off ended at its hour', () => {
  const held = service();
  const { id } = held.ask();
  const expires = held.time.now + HOUR;
  held.restart(8 * 24 * HOUR);
  expect(held.store.asked(id)).toEqual({
    state: 'expired',
    at: expires,
    outcome: 'refused',
    code: 'APPROVAL_EXPIRED',
  });
});

test('an allowed write of a stopped service has no known end', () => {
  const held = service();
  const { id, request } = held.ask();
  held.keys.decide(request, true);
  const at = held.time.now;
  held.restart(10);
  expect(held.store.asked(id)).toEqual({
    state: 'allowed',
    at,
    outcome: 'unknown',
    code: 'PROCESS_INTERRUPTED',
  });
});

test('a request that is gone does not wait for ever', () => {
  const held = service();
  const { id } = held.ask();
  const keys = { decision: () => null, listen: () => () => {} };
  followDecisions(held.store, keys);
  expect(held.store.asked(id)).toMatchObject({ state: 'expired', at: null });
});

test('a journal that cannot be written stops no decision', () => {
  const held = service();
  const { request } = held.ask();
  held.store.settle = () => {
    throw new Error('disk full');
  };
  expect(held.keys.decide(request, true).approval.state).toBe('running');
});

test('the owner decides over the API, and the record of the first call follows', async () => {
  await using accounts = await twoAccounts();
  const { send, store } = accounts;
  const made = await send('/keys/issue', {
    name: 'Support',
    chats: null,
    writing: 'ask',
  });
  const authorization = `Bearer ${JSON.parse(made.text).token}`;
  const app = { 'x-fixture-app': 'yes' };
  const states = [];
  for (const allow of [true, false]) {
    const message = { channel: '501', message: 'Hello' };
    const refused = await send('/sendMessage', message, { authorization });
    const id = JSON.parse(refused.text).error.details.approvalId;
    const [entry] = store.list({
      limit: 1,
      changesOnly: false,
      problemsOnly: false,
    }).entries;
    if (!entry) throw new Error('The call has no record');
    expect(store.asked(entry.id)).toMatchObject({ state: 'waiting' });
    const { state } = JSON.parse((await send('/keys/decide', { id, allow }, app)).text);
    const asked = store.asked(entry.id);
    expect(asked?.outcome).toBe(allow ? state : 'refused');
    states.push(asked?.state);
  }
  expect(states).toEqual(['allowed', 'denied']);
});
