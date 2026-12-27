import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ActivitySnapshot,
  activityLiveContract,
  activityPage,
  activityPeers,
  activityPhoto,
  clientOriginHeader,
  encodeClientOrigin,
  telegramContract,
} from '@stitchgram/shared';
import { AppError, createContractFactory } from 'stitchkit/contract';
import { createClient } from 'stitchkit/http';
import { followLiveFeed } from 'stitchkit/live';
import { createServer, implement } from 'stitchkit/server';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { fromOwnerApp } from '../access/owner-app';
import { recipientsService } from '../access/recipients';
import { telegramSurface } from '../server/surface';
import type { WatchConfig } from '../telegram/watch-config';
import { testingServices } from '../testing/service';
import { TestStore } from '../testing/store';
import { appWindow } from '../window/window';
import { describeCall } from './classify';
import { activityJournal, observeConnection } from './journal';
import { journalTarget } from './names';
import { KnownPeers } from './peers';
import { activityService } from './service';
import { type ActivityStart, ActivityStore } from './store';

/** A working key for chosen chats. */
const CHAT_KEY = `tgk_${'k'.repeat(43)}`;
const SECRET = 'fixture-owner';
const TEXT = 'private fixture text';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const { defineContract } = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
});
const { sendMessage, getMessages, downloadMedia } = telegramContract.endpoints;
const contract = defineContract(
  { prefix: '', scope: 'account' },
  { sendMessage, getMessages, downloadMedia },
);

function fixture(identify?: Parameters<typeof activityJournal>[0]['identify']) {
  const store = new ActivityStore(':memory:');
  const grants = new TestStore(':memory:');
  const peers = new KnownPeers();
  peers.add({
    id: '-100123',
    username: 'Fixture_News',
    title: 'Fixture news',
    kind: 'channel',
  });
  peers.add({ id: '5', username: null, title: 'Fixture contact', kind: 'person' });
  peers.add({ id: '6', username: 'new_example', title: 'New Example', kind: 'person' });
  const lookups: string[] = [];
  let policy: WatchConfig = {
    enabled: false,
    wakeTarget: '',
    wakeOn: 'private',
    until: new Date(0).toISOString(),
    replyGuard: true,
    replyAllowlist: [{ id: 5, note: 'Fixture contact' }],
    mandate: 'kept',
  };
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  const account = implement(contract, {
    sendMessage: ({ input }) => {
      if (input.channel === 'refused')
        throw new AppError('TELEGRAM_WRITE_REFUSED', { message: TEXT, status: 400 });
      if (input.channel === 'lost')
        throw new AppError('TELEGRAM_WRITE_OUTCOME_UNKNOWN', {
          message: TEXT,
          status: 409,
        });
      return { ok: true as const, messageId: 7 };
    },
    getMessages: () => ({ ok: true as const, messages: [] }),
    downloadMedia: () => {
      throw new Error(TEXT);
    },
  });
  const surface = telegramSurface(
    account,
    SECRET,
    () => ({}),
    {
      ...testingServices(client, grants),
      resolve: {
        bot: (token) => grants.resolve(token),
        chats: (token) => (token === CHAT_KEY ? 'key' : null),
      },
    },
    {
      journal: activityJournal({
        store,
        account: () => ({ name: 'main', peers }),
        grant: (id) => grants.get(id),
        chatKey: (id) => ({
          id,
          name: 'none',
          chats: [{ id: '-100999', title: 'Harbour News', username: null }],
        }),
        identify,
      }),
      store,
      source: activityService({
        host: 'Workstation',
        store,
        account: { id: '42', name: 'Fixture', username: null },
        connection: () => ({
          state: 'connected',
          connected: true,
          observedAt: new Date().toISOString(),
        }),
        accounts: () => [],
        grants: () => grants.overview(),
        keys: { list: () => [], approvals: () => [], waiting: () => 0 },
        peers,
        findUsername: async (username) => {
          lookups.push(username);
          return username === 'far_example'
            ? { id: '77', title: 'Far Example', username, kind: 'person' }
            : null;
        },
        photo: async (id) => (id === 'me' ? '/9gB' : id === '-100123' ? '/9gC' : null),
        recipients: () => policy,
      }),
      recipients: recipientsService({
        peer: async (id) => peers.get(id),
        trusted: async (request) => request?.headers.get('x-fixture-app') === 'yes',
        list: {
          load: () => policy,
          save: (next) => {
            policy = next;
          },
        },
      }),
      window: appWindow({ store, approvals: () => [] }),
    },
  );
  const server = createServer({
    hostname: '127.0.0.1',
    port: 0,
    ...surface.config,
    wrapFetch: observeConnection,
    logging: false,
  });
  cleanups.push(async () => {
    surface.disconnect();
    await server.shutdown({ gracePeriodMs: 500, forceTimeoutMs: 500 });
    await surface.close();
    await client.destroy();
    store.close();
    grants.close();
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(new URL(path, server.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${SECRET}`,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const mcp = (name: string, args: unknown, token = SECRET) =>
    post(
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
      },
    );
  const all = () =>
    store.list({ limit: 200, changesOnly: false, problemsOnly: false }).entries;
  return { store, grants, server, post, mcp, all, lookups, policy: () => policy };
}
const caller = {
  [clientOriginHeader]: encodeClientOrigin({
    app: 'stitchgram',
    via: 'cli',
    host: 'Workstation',
    user: 'tester',
    harness: 'Claude Code',
    session: 'desk:runner',
    cwd: '/work/shop',
  }),
};

test('a CLI call records its caller, place, target and outcome without message text', async () => {
  const { post, all } = fixture();
  expect(
    (await post('/sendMessage', { channel: '@fixture_news', message: TEXT }, caller))
      .status,
  ).toBe(200);
  const [entry] = all();
  expect(entry).toMatchObject({
    operation: 'sendMessage',
    kind: 'effect',
    outcome: 'succeeded',
    code: null,
    caller: 'desk:runner',
    origin: 'Workstation:/work/shop',
    transport: 'http',
    principal: 'operator',
    target: '@fixture_news',
    targetTitle: 'Fixture news',
  });
  expect(entry?.durationMs).toBeNumber();
  expect(JSON.stringify(all())).not.toContain(TEXT);
  expect(JSON.stringify(all())).not.toContain(SECRET);
});

test('new operations name their method, action and chat, and never an invite, a person or an argument', () => {
  const describe = (operation: string, input: unknown) =>
    describeCall('', operation, input);
  expect(
    describe('callApi', {
      method: 'messages.SendVote',
      confirm: true,
      params: { peer: '@fixture_news', options: [TEXT] },
    }),
  ).toMatchObject({
    kind: 'effect',
    action: 'messages.SendVote',
    target: '@fixture_news',
    targetTitle: null,
  });
  expect(
    describe('readApi', {
      method: 'messages.GetHistory',
      params: { channel: 5, q: TEXT },
    }),
  ).toMatchObject({ kind: 'read', target: '5' });
  expect(
    describe('setMember', { channel: '-1', user: TEXT, action: 'ban', confirm: true }),
  ).toMatchObject({ kind: 'effect', action: 'ban', target: '-1' });
  const request = { id: '0b0f1c52-0000-4000-8000-000000000001' };
  expect(describeCall('key', 'approval', request)).toMatchObject({
    service: 'key',
    kind: 'read',
    target: null,
  });
  expect(describeCall('key', 'withdraw', request)).toMatchObject({
    service: 'key',
    kind: 'access',
    target: null,
  });
  expect(describeCall('keys', 'decide', { ...request, allow: true })).toMatchObject({
    service: 'keys',
    kind: 'access',
    target: null,
  });
  expect(describeCall('keys', 'revoke', request)).toMatchObject({ target: request.id });
  expect(
    describe('createChat', { title: 'News', about: TEXT, kind: 'channel' }),
  ).toMatchObject({ target: null, targetTitle: 'News' });
  expect(describe('waitForMessage', { channel: '-1', contains: TEXT })).toMatchObject({
    kind: 'read',
    action: null,
  });
  expect(
    describe('transcribeMessages', { channel: '-1', messageIds: [1, 2] }),
  ).toMatchObject({ kind: 'local', target: '-1', items: 2 });
  for (const [operation, input] of [
    ['joinChat', { invite: TEXT }],
    ['createInviteLink', { channel: '-1', title: TEXT }],
    ['sendPoll', { channel: '-1', question: TEXT, options: [TEXT] }],
    ['updateChat', { channel: '-1', title: TEXT }],
    ['findChats', { query: TEXT }],
    ['saveHistory', { channel: '-1', since: TEXT, file: `/data/${TEXT}.json` }],
    ['callApi', { method: 'messages.SendMessage', params: { message: TEXT } }],
    ['setMember', { channel: '-1', user: TEXT, action: 'add' }],
  ] as const)
    expect(JSON.stringify(describe(operation, input))).not.toContain(TEXT);
});

test('refused, uncertain and failed calls stay distinct', async () => {
  const { post, all } = fixture();
  await post('/sendMessage', { channel: 'refused', message: TEXT }, caller);
  await post('/sendMessage', { channel: 'lost', message: TEXT }, caller);
  await post(
    '/downloadMedia',
    { channel: 'a', messageIds: [1, 2], dir: '/fixture' },
    caller,
  );
  expect(all().map(({ outcome, code, items }) => ({ outcome, code, items }))).toEqual([
    { outcome: 'failed', code: 'INTERNAL_ERROR', items: 2 },
    { outcome: 'unknown', code: 'TELEGRAM_WRITE_OUTCOME_UNKNOWN', items: null },
    { outcome: 'refused', code: 'TELEGRAM_WRITE_REFUSED', items: null },
  ]);
  expect(JSON.stringify(all())).not.toContain(TEXT);
});

test('calls stopped before the handler are recorded once', async () => {
  const { post, all } = fixture();
  expect(
    (
      await post(
        '/sendMessage',
        { channel: 'a', message: 'b' },
        { authorization: 'Bearer wrong' },
      )
    ).status,
  ).toBe(401);
  expect((await post('/sendMessage', { channel: 'a' }, caller)).status).toBe(400);
  expect(
    all().map(({ outcome, principal, caller: name }) => [outcome, principal, name]),
  ).toEqual([
    ['refused', 'operator', 'desk:runner'],
    ['refused', 'none', expect.any(String)],
  ]);
});

test('a malformed caller label neither fails the call nor becomes a name', async () => {
  const { post, all } = fixture(() => null);
  for (const label of ['%', '%7B%7D', 'x'.repeat(9000)])
    expect(
      (
        await post(
          '/getMessages',
          { channel: 'a', messageIds: [1] },
          { [clientOriginHeader]: label },
        )
      ).status,
    ).toBe(200);
  expect(all().map(({ caller: name, client }) => [name, client])).toEqual(
    Array.from({ length: 3 }, () => ['Unidentified caller', null]),
  );
});

test("the caller's process is named for a call and for a refusal, and a failed search changes neither", async () => {
  const call = (post: ReturnType<typeof fixture>['post'], token: string) =>
    post(
      '/getMessages',
      { channel: 'a', messageIds: [1] },
      { authorization: `Bearer ${token}` },
    ).then(({ status }) => status);
  const named = fixture(() => ({ pid: 5, command: 'curl', cwd: '/work/shop' }));
  expect([await call(named.post, SECRET), await call(named.post, 'wrong')]).toEqual([
    200, 401,
  ]);
  expect(named.all().map(({ caller: name }) => name)).toEqual([
    'shop (curl)',
    'shop (curl)',
  ]);

  const failing = fixture(() => {
    throw new Error('no process table');
  });
  expect([await call(failing.post, SECRET), await call(failing.post, 'wrong')]).toEqual([
    200, 401,
  ]);
  expect(failing.all().map(({ caller: name }) => name)).toEqual([
    'Unauthorized caller',
    'Unidentified caller',
  ]);
});

test('MCP and scoped calls name the grant holder and cannot read the journal', async () => {
  const { grants, mcp, post, all } = fixture(() => null);
  const { token } = grants.issue(
    {
      peer: '123',
      subject: 'runner',
      project: 'acme/shop',
      task: 'checkout',
      durationMinutes: 1,
      maxReads: 5,
      maxWrites: 1,
      allowWrites: false,
      allowMedia: false,
      effectsAcknowledged: true,
    },
    '42',
    'Shop bot',
    1,
  );
  expect((await mcp('getMessages', { channel: '-100123', messageIds: [1] })).status).toBe(
    200,
  );
  const denied = await mcp(
    'run_test',
    { actionKey: 'fixture-key', action: { operation: 'send', text: TEXT } },
    token,
  );
  expect(denied.status).toBe(200);
  expect(
    (
      await post(
        '/sendMessage',
        { channel: 'a', message: TEXT },
        { authorization: `Bearer ${token}` },
      )
    ).status,
  ).toBe(403);
  const [broad, run, read] = all();
  expect(read).toMatchObject({
    transport: 'mcp',
    principal: 'operator',
    targetTitle: 'Fixture news',
  });
  expect(run).toMatchObject({
    service: 'test',
    action: 'send',
    kind: 'effect',
    outcome: 'refused',
    code: 'WRITES_DISABLED',
    principal: 'grant',
    caller: 'runner',
    target: '123',
    targetTitle: 'Shop bot',
    grant: { project: 'acme/shop', task: 'checkout' },
  });
  expect(broad).toMatchObject({
    operation: 'sendMessage',
    outcome: 'refused',
    principal: 'grant',
  });
  expect(JSON.stringify(all())).not.toContain(TEXT);
  const before = all().length;
  for (const path of ['/activity/list', '/activity/overview', '/activity/access']) {
    expect((await post(path, {}, { authorization: `Bearer ${token}` })).ok).toBe(false);
    expect((await post(path, {})).status).toBe(200);
  }
  expect(all()).toHaveLength(before);
});

test('a caller shows the agent of its last call', () => {
  let now = 1_000;
  const store = new ActivityStore(':memory:', () => now);
  cleanups.push(() => store.close());
  const client = {
    app: 'stitchgram',
    via: 'cli' as const,
    version: null,
    host: null,
    user: null,
    harness: null,
    session: 'desk:a',
    conversation: null,
    cwd: null,
  };
  for (const harness of ['Codex', 'Claude Code']) {
    now += 1_000;
    store.begin(start({ client: { ...client, harness } }));
  }
  store.begin(start({ mcpClient: 'codex-mcp-client' }));
  store.begin(start({ client: { ...client, session: 'desk:b' } }));
  expect(
    Object.fromEntries(store.callers().map(({ name, agent }) => [name, agent])),
  ).toEqual({
    'desk:a': 'Claude Code',
    'codex-mcp-client': 'codex-mcp-client',
    'desk:b': null,
  });
});

test('an unlabelled local call is traced to the process that owns the connection', async () => {
  const { server, store, all } = fixture();
  const cwd = mkdtempSync(join(tmpdir(), 'stitchgram-caller-'));
  cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));
  const script = `const r = await fetch(${JSON.stringify(new URL('/getMessages', server.url).href)}, {
		method: "POST", headers: { "content-type": "application/json", authorization: "Bearer ${SECRET}" },
		body: JSON.stringify({ channel: "a", messageIds: [1] }),
	}); await r.text(); await Bun.sleep(4000);`;
  const child = Bun.spawn(['bun', '-e', script], {
    cwd,
    stdout: 'ignore',
    stderr: 'inherit',
  });
  cleanups.push(() => child.kill());
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('caller was not identified')), 8000);
    store.listen(() => {
      if (!all()[0]?.process) return;
      clearTimeout(timer);
      resolve();
    });
  });
  expect(all()[0]).toMatchObject({ process: { pid: child.pid }, address: '127.0.0.1' });
  expect(all()[0]?.process?.cwd).toEndWith(cwd.split('/').at(-1) ?? '?');
  expect(JSON.stringify(all())).not.toContain(SECRET);
}, 15_000);

const from = (conversation: string) => ({
  [clientOriginHeader]: encodeClientOrigin({
    app: 'stitchgram',
    via: 'cli',
    session: 'desk:runner',
    conversation,
  }),
});

test('a call keeps its conversation and its purpose, and both can be searched', async () => {
  const { post, mcp, all } = fixture();
  const read = { channel: '@fixture_news', messageIds: [1] };
  await post(
    '/getMessages',
    { ...read, purpose: 'Look for the harbour date' },
    from('a'),
  );
  await post('/getMessages', read, from('b'));
  await mcp('getMessages', { ...read, purpose: 'Check the answer' });
  expect(all().map(({ purpose, client }) => [purpose, client?.conversation])).toEqual([
    ['Check the answer', undefined],
    [null, 'b'],
    ['Look for the harbour date', 'a'],
  ]);
  const found = async (query: object) =>
    activityPage.parse(await (await post('/activity/list', query)).json()).total;
  expect(await found({ conversation: 'a' })).toBe(1);
  expect(await found({ conversation: 'c' })).toBe(0);
  expect(await found({ search: 'harbour date' })).toBe(1);
  // A purpose is one phrase. A longer text is refused and does not enter the journal.
  const long = 'x'.repeat(161);
  expect((await post('/getMessages', { ...read, purpose: long })).status).toBe(400);
  expect(all()[0]).toMatchObject({ outcome: 'refused', purpose: null });
});

test('the live feed pushes a new entry and rejects other credentials', async () => {
  const { server, post } = fixture();
  const open = (token: string) => {
    const seen: number[] = [];
    const arrivals: (() => void)[] = [];
    const client = createClient(activityLiveContract, {
      baseUrl: server.url.toString(),
      headers: { authorization: `Bearer ${token}` },
    });
    const feed = followLiveFeed<ActivitySnapshot, ActivitySnapshot>({
      open: (signal) => client.watch.withOptions({ signal }),
      apply: (_, change) => change,
    });
    cleanups.push(() => feed.close());
    feed.subscribe(() => {
      const { phase, state } = feed.getSnapshot();
      if (phase !== 'live' || !state) return;
      seen.push(state.entries.length);
      for (const arrival of arrivals.splice(0)) arrival();
    });
    return {
      seen,
      ready: feed.ready(),
      next: () => new Promise<void>((resolve) => arrivals.push(resolve)),
    };
  };
  const live = open(SECRET);
  await live.ready;
  expect(live.seen).toEqual([0]);
  const arrival = live.next();
  await post('/getMessages', { channel: 'a', messageIds: [1] }, caller);
  await arrival;
  expect(live.seen.at(-1)).toBe(1);
  for (const token of ['wrong', CHAT_KEY]) {
    const denied = open(token);
    await expect(denied.ready).rejects.toThrow();
    expect(denied.seen).toEqual([]);
  }
});

const start = (over: Partial<ActivityStart> = {}): ActivityStart => ({
  account: 'main',
  service: 'account',
  operation: 'getMessages',
  action: null,
  kind: 'read',
  transport: 'http',
  principal: 'operator',
  grant: null,
  key: null,
  purpose: null,
  target: null,
  targetTitle: null,
  items: null,
  client: null,
  process: null,
  mcpClient: null,
  address: null,
  ...over,
});

test("only the owner's app changes who can receive messages, and the journal keeps the attempt", async () => {
  const { post, all, policy, grants } = fixture(() => null);
  const refused = await post('/recipients/add', { id: '6', note: 'New' });
  expect([refused.status, policy().replyAllowlist.length]).toEqual([403, 1]);
  expect(all()[0]).toMatchObject({
    service: 'recipients',
    operation: 'add',
    kind: 'access',
    outcome: 'refused',
    code: 'OWNER_APP_REQUIRED',
    target: '6',
    targetTitle: 'New Example',
  });
  expect((await post('/recipients/remove', { id: '5' })).status).toBe(403);
  const app = { 'x-fixture-app': 'yes' };
  const { token } = grants.issue(
    {
      peer: '123',
      subject: 'runner',
      project: 'acme/shop',
      task: 'checkout',
      durationMinutes: 1,
      maxReads: 5,
      maxWrites: 1,
      allowWrites: true,
      allowMedia: false,
      effectsAcknowledged: true,
    },
    '42',
    'Shop bot',
    1,
  );
  expect(
    (
      await post(
        '/recipients/add',
        { id: '6', note: 'New' },
        { ...app, authorization: `Bearer ${token}` },
      )
    ).ok,
  ).toBe(false);
  expect(
    (await post('/recipients/add', { id: '-100123', note: 'A channel' }, app)).status,
  ).toBe(400);
  expect((await post('/recipients/add', { id: '999', note: 'Nobody' }, app)).status).toBe(
    404,
  );
  expect(policy().replyAllowlist).toEqual([{ id: 5, note: 'Fixture contact' }]);
  for (const note of ['New', 'Renamed'])
    expect((await post('/recipients/add', { id: '6', note }, app)).status).toBe(200);
  expect(policy()).toMatchObject({
    replyGuard: true,
    mandate: 'kept',
    replyAllowlist: [{ id: 5 }, { id: 6, note: 'Renamed' }],
  });
  expect((await post('/recipients/note', { id: '5', note: 'Mine' })).status).toBe(403);
  expect(
    (await post('/recipients/note', { id: '7', note: 'Not on the list' }, app)).status,
  ).toBe(404);
  expect((await post('/recipients/note', { id: '5', note: '' }, app)).status).toBe(200);
  // The name comes from Telegram. The note is separate, and a changed note keeps its place.
  expect((await (await post('/activity/access', {})).json()).recipients).toEqual([
    { id: '5', title: 'Fixture contact', username: null, note: '' },
    { id: '6', title: 'New Example', username: 'new_example', note: 'Renamed' },
  ]);
  policy().replyAllowlist.push({ id: 8, note: 'No chat' });
  expect((await (await post('/activity/access', {})).json()).recipients[2]).toEqual({
    id: '8',
    title: null,
    username: null,
    note: 'No chat',
  });
  expect((await post('/recipients/remove', { id: '8' }, app)).status).toBe(200);
  expect((await post('/recipients/remove', { id: '5' }, app)).status).toBe(200);
  expect(policy().replyAllowlist).toEqual([{ id: 6, note: 'Renamed' }]);
  const tools = await (
    await post(
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
      },
    )
  ).text();
  const names = [...tools.matchAll(/"name":"(\w+)"/g)].map((match) => match[1]);
  expect(names).toContain('sendMessage');
  expect(names.filter((name) => /recipient/i.test(name ?? ''))).toEqual([]);
});

test("another local program is not the owner's app", async () => {
  const answers: boolean[] = [];
  const server = createServer({
    hostname: '127.0.0.1',
    port: 0,
    services: [],
    logging: false,
    wrapFetch: observeConnection,
    rawRoutes: [
      {
        method: 'GET',
        path: '/who',
        async handler(request) {
          answers.push(await fromOwnerApp(request));
          return new Response(null);
        },
      },
    ],
  });
  cleanups.push(() => server.shutdown({ gracePeriodMs: 500, forceTimeoutMs: 500 }));
  const curl = Bun.spawn([
    'curl',
    '-s',
    '-H',
    'X-StitchGram-Client: %7B%22app%22%3A%22StitchGram%22%2C%22via%22%3A%22app%22%7D',
    new URL('/who', server.url).href,
  ]);
  expect(await curl.exited).toBe(0);
  expect(answers).toEqual([false]);
  expect(await fromOwnerApp(new Request('http://127.0.0.1/'))).toBe(false);
  expect(await fromOwnerApp(undefined)).toBe(false);
});

test('a chat is found by name, and Telegram is asked only on request', async () => {
  const { post, lookups } = fixture(() => null);
  const find = async (body: object) =>
    activityPeers
      .parse(await (await post('/activity/peers', body)).json())
      .peers.map(({ id }) => id);
  expect(await find({})).toEqual(['-100123', '5', '6']);
  expect(await find({ search: 'exam' })).toEqual(['6']);
  expect(await find({ search: '@Fixture_News' })).toEqual(['-100123']);
  expect(await find({ search: 'fixture', kinds: ['person'] })).toEqual(['5']);
  expect(await find({ search: '6' })).toEqual(['6']);
  expect(await find({ search: 'far_example' })).toEqual([]);
  expect(lookups).toEqual([]);
  expect(await find({ search: 'https://t.me/far_example', lookUp: true })).toEqual([
    '77',
  ]);
  expect(await find({ search: '@new_example', lookUp: true })).toEqual(['6']);
  expect(await find({ search: 'two words', lookUp: true })).toEqual([]);
  expect(lookups).toEqual(['far_example']);
});

test('the journal opens on one caller or one chat, whatever name the call used', async () => {
  const { post, store } = fixture(() => null);
  const targets = [
    '-100123',
    '@fixture_news',
    'https://t.me/Fixture_News/7',
    'Fixture_News',
    'fixtureXnews',
    '5',
  ];
  const client = {
    app: 'stitchgram',
    via: 'cli' as const,
    version: null,
    host: null,
    user: null,
    harness: null,
    conversation: null,
    cwd: null,
  };
  for (const target of targets) {
    const entry = start({
      target: journalTarget(target),
      client: { ...client, session: target === '5' ? 'one' : 'two' },
    });
    store.finish(store.begin(entry), { outcome: 'succeeded', code: null });
  }
  const list = async (query: object) =>
    activityPage
      .parse(await (await post('/activity/list', query)).json())
      .entries.map(({ target }) => target);
  for (const chat of ['-100123', '@Fixture_News'])
    expect(await list({ chat })).toEqual([
      'Fixture_News',
      '@Fixture_News',
      '@fixture_news',
      '-100123',
    ]);
  expect(await list({ chat: '@nobody_known' })).toEqual([]);
  const name = store.list({ limit: 1, changesOnly: false, problemsOnly: false })
    .entries[0]?.caller;
  expect(await list({ caller: name })).toEqual(['5']);
  expect(await list({ caller: name, chat: '-100123' })).toEqual([]);
});

test('a changed grant names its bot in the journal', async () => {
  const { post, all, grants } = fixture(() => null);
  const { grant } = grants.issue(
    {
      peer: '123',
      subject: 'runner',
      project: 'acme/shop',
      task: 'checkout',
      durationMinutes: null,
      maxReads: null,
      maxWrites: null,
      allowWrites: true,
      allowMedia: false,
      effectsAcknowledged: true,
    },
    '42',
    'Shop bot',
    1,
  );
  expect(
    (
      await post('/test-admin/update', {
        id: grant.id,
        durationMinutes: 60,
        effectsAcknowledged: true,
      })
    ).status,
  ).toBe(200);
  expect((await post('/test-admin/revoke', { id: grant.id })).status).toBe(200);
  expect(all().slice(0, 2)).toMatchObject([
    {
      operation: 'revoke',
      kind: 'access',
      target: '123',
      targetTitle: 'Shop bot',
      principal: 'operator',
      grant: null,
    },
    { operation: 'update', kind: 'access', target: '123', targetTitle: 'Shop bot' },
  ]);
});

test('history pages by ID, filters literally and reports the full total', () => {
  const store = new ActivityStore(':memory:');
  cleanups.push(() => store.close());
  for (let index = 0; index < 5; index++)
    store.finish(
      store.begin(start({ target: index === 2 ? '100%_done' : `peer${index}` })),
      { outcome: 'succeeded', code: null },
    );
  store.finish(store.begin(start({ kind: 'effect', operation: 'sendMessage' })), {
    outcome: 'refused',
    code: 'TELEGRAM_WRITE_REFUSED',
  });
  const first = activityPage.parse(
    store.list({ limit: 4, changesOnly: false, problemsOnly: false }),
  );
  expect([first.entries.length, first.total]).toEqual([4, 6]);
  const second = store.list({
    limit: 4,
    changesOnly: false,
    problemsOnly: false,
    before: first.nextBefore ?? 0,
  });
  expect([second.entries.length, second.total, second.nextBefore]).toEqual([2, 6, null]);
  expect(
    store.list({ limit: 9, changesOnly: false, problemsOnly: false, search: '%_' }).total,
  ).toBe(1);
  expect(store.list({ limit: 9, changesOnly: true, problemsOnly: false }).total).toBe(1);
  expect(
    store.list({ limit: 9, changesOnly: false, problemsOnly: false, outcome: 'refused' })
      .total,
  ).toBe(1);
  expect(
    store
      .list({ limit: 9, changesOnly: false, problemsOnly: true })
      .entries.map(({ outcome }) => outcome),
  ).toEqual(['refused']);
  expect(store.day()).toMatchObject({ calls: 6, changes: 1, problems: 1 });
});

test('a restart closes interrupted calls, keeps the file private and retains changes over reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stitchgram-activity-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'activity.sqlite');
  const first = new ActivityStore(path);
  const effect = first.begin(start({ kind: 'effect', operation: 'sendMessage' }));
  const read = first.begin(start());
  first.close();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const db = new Database(path);
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20100)
		INSERT INTO activity(at,service,operation,kind,outcome,caller,transport,principal)
		SELECT 1,'account','getMessages','read','succeeded','x','http','operator' FROM n`);
  db.close();
  const second = new ActivityStore(path);
  cleanups.push(() => second.close());
  expect(second.get(effect)).toMatchObject({
    outcome: 'unknown',
    code: 'PROCESS_INTERRUPTED',
  });
  expect(second.get(read)).toBeNull();
  expect(
    second.list({ limit: 1, changesOnly: false, problemsOnly: false, kind: 'read' })
      .total,
  ).toBe(20_000);
});

test('a photo is for the owner only, never costs a username lookup and is not recorded', async () => {
  const { post, grants, all } = fixture();
  const image = async (peer: string) =>
    activityPhoto.parse(await (await post('/activity/photo', { peer })).json()).image;
  expect(await image('42')).toBe('/9gB');
  expect(await image('@fixture_news')).toBe('/9gC');
  expect(await image('@somebody_else')).toBeNull();
  expect(
    (await post('/activity/photo', { peer: '42' }, { authorization: 'Bearer wrong' }))
      .status,
  ).toBe(401);
  const { token } = grants.issue(
    {
      peer: '5',
      subject: 'runner',
      project: 'sample',
      task: 'fixture',
      durationMinutes: 5,
      maxReads: 1,
      maxWrites: 1,
      allowWrites: false,
      allowMedia: false,
      effectsAcknowledged: true,
    },
    '42',
    'Sample',
    1,
  );
  const scoped = await post(
    '/activity/photo',
    { peer: '42' },
    { authorization: `Bearer ${token}` },
  );
  expect([401, 403]).toContain(scoped.status);
  expect(all().filter((entry) => entry.outcome === 'succeeded')).toHaveLength(0);
});
