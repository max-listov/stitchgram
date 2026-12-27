import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Approval } from '@stitchgram/shared';
import { type ActivityStart, ActivityStore } from '../activity/store';
import { askOf, reasonOf } from './asks';
import { chatLink } from './chat-link';
import { openProgramSocket } from './socket';
import { agentSteps, type StepsSource } from './steps';
import {
  listInStitchMux,
  listThisProgram,
  programSocket,
  unlistFromStitchMux,
} from './stitchmux';

let home: string;
const cleanups: (() => unknown)[] = [];
beforeEach(() => {
  // The path of a socket has a limit of about a hundred characters.
  home = mkdtempSync(join(tmpdir(), 'sg-'));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  rmSync(home, { recursive: true, force: true });
});

const SECRET_TEXT = 'The door code is 4821';
const photo = Buffer.from([0xff, 0xd8, 0xff, 1]).toString('base64');
const call = (conversation: string | null, over: Partial<ActivityStart> = {}) =>
  ({
    account: 'main',
    service: 'account',
    operation: 'iterMessages',
    action: null,
    kind: 'read',
    transport: 'http',
    principal: 'operator',
    grant: null,
    key: null,
    target: '-1001000000005',
    targetTitle: 'Harbour News',
    items: null,
    purpose: 'Look for the opening day',
    client: {
      app: 'stitchgram',
      via: 'cli',
      version: null,
      host: null,
      user: null,
      harness: null,
      session: null,
      conversation,
      cwd: null,
    },
    process: null,
    mcpClient: null,
    address: null,
    ...over,
  }) satisfies ActivityStart;
const waiting: Approval = {
  id: 'request-1',
  key: { id: 'key-1', name: 'Assistant' },
  operation: 'sendMessage',
  chat: { id: '501', title: 'Nina', username: null },
  fields: [
    { name: 'message', value: SECRET_TEXT },
    { name: 'purpose', value: 'Confirm the meeting' },
  ],
  messages: [{ id: 7, text: SECRET_TEXT }],
  conversation: 'one',
  createdAt: 1,
  expiresAt: 2,
  state: 'waiting',
  code: null,
};

async function open(over: Partial<StepsSource> = {}) {
  const store = new ActivityStore(':memory:');
  const approvals: Approval[] = [];
  const opened: string[] = [];
  /** The app shows the question to the owner and has no answer yet. */
  const asked = new Set<string>();
  let tell = () => {};
  const steps = agentSteps({
    store,
    owner: {
      isAsking: (id) => asked.has(id),
      onChange(listener) {
        tell = listener;
        return () => {};
      },
    },
    approvals: () => approvals,
    accountOf: () => 'main',
    chat: (_account, target) => ({
      id: target,
      username: null,
      photo: () => Promise.resolve(target.startsWith('-100') ? photo : null),
    }),
    desktop: {
      openLink: (url) => Promise.resolve(opened.push(url) > 0),
      openRequest: (id) => Promise.resolve(opened.push(id) > 0),
      decide: async ({ request }) => {
        asked.add(request.id);
        tell();
        return true;
      },
    },
    ...over,
  });
  const path = programSocket(home);
  const socket = await openProgramSocket(path, steps.services);
  cleanups.push(() => {
    steps.close();
    return socket.close();
  });
  const ask = async (route: string, input: object) => {
    const answer = await fetch(`http://program${route}`, {
      unix: path,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    return { status: answer.status, body: await answer.json() };
  };
  /** Reads the feed as StitchMux does: line by line, and only what it knows. */
  async function read(route: string) {
    const answer = await fetch(`http://program/activity/${route}`, { unix: path });
    const reader = answer.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (!reader) throw new Error('The feed has no body');
    cleanups.push(() => reader.cancel());
    let rest = '';
    return async () => {
      for (;;) {
        const end = rest.indexOf('\n');
        if (end < 0) {
          const { value, done } = await reader.read();
          if (done) throw new Error('The feed ended');
          rest += value;
          continue;
        }
        const { data } = JSON.parse(rest.slice(0, end) || '{}');
        rest = rest.slice(end + 1);
        if (data) return data.state ?? data.change;
      }
    };
  }
  const follow = (conversation: string) => read(`follow?conversation=${conversation}`);
  return { store, approvals, opened, path, ask, follow, read };
}

test('one conversation is told as it happens, and another one is not in it', async () => {
  const { store, follow, ask } = await open();
  const next = await follow('one');
  expect(await next()).toEqual({ conversation: 'one', entries: [], asks: [] });

  store.begin(call('two'));
  store.begin(call(null));
  const id = store.begin(call('one'));
  const running = await next();
  expect(running.entries).toEqual([
    {
      id,
      at: expect.any(Number),
      durationMs: null,
      operation: 'iterMessages',
      outcome: 'running',
      code: null,
      caption: 'Look for the opening day',
      detail: null,
      pageTitle: 'Harbour News',
      sitePicture: null,
      showable: true,
      approval: null,
    },
  ]);
  // The photo comes after the step. The end of the call keeps its ID.
  const [{ sitePicture }] = (await next()).entries;
  expect((await ask('/activity/picture', { sha256: sitePicture })).body).toEqual({
    mediaType: 'image/jpeg',
    base64: photo,
  });
  store.finish(id, { outcome: 'succeeded', code: null });
  expect((await next()).entries).toMatchObject([{ id, outcome: 'succeeded' }]);
  expect(await ask('/activity/picture', { sha256: '0'.repeat(64) })).toMatchObject({
    status: 404,
  });
});

test('older steps come in pages with their photos', async () => {
  const { store, ask } = await open();
  const ids = [1, 2, 3].map(() => store.begin(call('one')));
  store.begin(call('two'));
  const first = await ask('/activity/list', { conversation: 'one', limit: 2 });
  expect(first.body.entries).toMatchObject([
    { id: ids[2], sitePicture: expect.any(String) },
    { id: ids[1], sitePicture: expect.any(String) },
  ]);
  const { body } = await ask('/activity/list', {
    conversation: 'one',
    limit: 2,
    before: first.body.nextBefore,
  });
  expect(body).toMatchObject({ entries: [{ id: ids[0] }], nextBefore: null });
  expect((await ask('/activity/list', { limit: 2 })).status).toBe(400);
});

test('a waiting write is told with everything that the owner decides on', async () => {
  const { store, approvals, opened, follow, ask } = await open();
  const next = await follow('one');
  await next();
  approvals.push(waiting, { ...waiting, id: 'request-2', conversation: 'two' });
  store.refuse(
    call('one', { operation: 'sendMessage', kind: 'effect', target: '501' }),
    'APPROVAL_REQUIRED',
  );
  const told = await next();
  expect(told.asks).toEqual([
    {
      id: 'request-1',
      request: 'Send message: Confirm the meeting',
      site: 'Nina',
      profileId: 'main',
      details: [
        { label: 'Message', value: SECRET_TEXT },
        { label: 'Message 7', value: SECRET_TEXT },
      ],
      decidable: true,
      deciding: false,
      expiresAt: 2,
    },
  ]);
  expect(JSON.stringify(told.entries)).not.toContain(SECRET_TEXT);

  const show = (id: string) => ask('/access/ask/show', { id, profileId: 'main' });
  expect((await show('request-1')).body).toEqual({ shown: true });
  expect((await show('gone')).body).toEqual({ shown: false });
  expect(opened).toEqual(['request-1']);

  approvals.splice(0);
  store.begin(call('one', { service: 'keys', operation: 'approve' }));
  expect((await next()).asks).toEqual([]);
});

test('the step of a write that asked tells the decision and then how the write ended', async () => {
  const { store, follow, ask } = await open();
  const next = await follow('one');
  await next();
  const write = { operation: 'sendMessage', kind: 'effect', target: '501' } as const;
  const id = store.begin(call('one', write));
  store.finish(id, { outcome: 'refused', code: 'APPROVAL_REQUIRED', request: 'r' });
  const step = async () => (await next()).entries[0];
  const waits = await step();
  expect(waits).toMatchObject({ id, outcome: 'refused', approval: { state: 'waiting' } });
  expect(waits.approval).not.toHaveProperty('at');

  const allowed = { state: 'allowed', at: 5 } as const;
  store.settle(id, { ...allowed, outcome: 'running', code: null });
  expect(await step()).toMatchObject({ id, outcome: 'running', approval: allowed });
  store.settle(id, { ...allowed, outcome: 'failed', code: 'TELEGRAM_ERROR' });
  const ended = { id, outcome: 'failed', code: 'TELEGRAM_ERROR', approval: allowed };
  expect(await step()).toMatchObject(ended);
  const { body } = await ask('/activity/list', { conversation: 'one' });
  expect(body.entries).toMatchObject([ended]);
});

test('every conversation with a waiting write is told, and a call that changes none is not', async () => {
  const { store, approvals, read } = await open({
    accountOf: (one) => (one.key.id === 'key-1' ? 'main' : null),
  });
  const next = await read('waiting');
  expect(await next()).toEqual({ waiting: [] });

  approvals.push(
    waiting,
    { ...waiting, id: 'request-2', conversation: 'two', fields: [] },
    { ...waiting, id: 'request-3', conversation: null },
    { ...waiting, id: 'request-4', key: { id: 'gone', name: 'Gone' } },
  );
  store.begin(call('one'));
  const one = { conversation: 'one', request: 'Send message: Confirm the meeting' };
  const two = { conversation: 'two', request: 'Send message' };
  expect(await next()).toEqual({ waiting: [one, two] });

  // The next item is the end of a wait and not this call.
  store.begin(call('one'));
  await Bun.sleep(150);
  approvals.shift();
  store.begin(call('one'));
  expect(await next()).toEqual({ waiting: [two] });
  approvals.splice(0);
  store.begin(call('one'));
  expect(await next()).toEqual({ waiting: [] });
});

test('a decision goes to the owner, and the feed says that the owner is asked', async () => {
  const { approvals, follow, ask } = await open();
  approvals.push(waiting);
  const next = await follow('one');
  expect((await next()).asks).toMatchObject([{ id: 'request-1', deciding: false }]);

  const decide = (id: string) =>
    ask('/access/ask/decide', { id, profileId: 'main', allow: true });
  expect((await decide('gone')).body).toEqual({ asked: false });
  expect((await decide('request-1')).body).toEqual({ asked: true });
  // The write still waits: only the app can allow it.
  expect((await next()).asks).toMatchObject([{ id: 'request-1', deciding: true }]);
});

test('a step opens its chat, and one without a chat opens nothing', async () => {
  const { store, opened, ask } = await open();
  const shown = async (over: Partial<ActivityStart>) =>
    (await ask('/activity/show', { id: store.begin(call('one', over)) })).body.shown;
  expect(await shown({})).toBe(true);
  expect(await shown({ target: null })).toBe(false);
  expect(await shown({ service: 'keys', target: 'harbour' })).toBe(false);
  expect((await ask('/activity/show', { id: 999 })).body).toEqual({ shown: false });
  expect(opened).toEqual(['tg://privatepost?channel=1000000005&post=999999999']);
});

test('a computer without a desktop offers nothing to show', async () => {
  const { store, approvals, follow, ask } = await open({ desktop: null });
  const id = store.begin(call('one'));
  const { body } = await ask('/activity/list', { conversation: 'one' });
  expect(body.entries).toMatchObject([{ id, showable: false }]);
  expect((await ask('/activity/show', { id })).body).toEqual({ shown: false });
  approvals.push(waiting);
  const next = await follow('one');
  expect((await next()).asks).toMatchObject([{ decidable: false }]);
  const decision = { id: 'request-1', profileId: 'main', allow: true };
  expect((await ask('/access/ask/decide', decision)).body).toEqual({ asked: false });
});

test('a chat has the link that the Telegram app understands', () => {
  expect(chatLink('501', 'nina_example')).toBe('tg://resolve?domain=nina_example');
  expect(chatLink('https://t.me/harbour_news/5', null)).toBe(
    'tg://resolve?domain=harbour_news',
  );
  expect(chatLink('501', null)).toBe('tg://openmessage?user_id=501');
  // A small group and an unusual name have none.
  for (const target of ['-501', 'a&b=c', 'x']) expect(chatLink(target, null)).toBeNull();
});

test('only this user can open the socket, and a file of an ended service is no obstacle', async () => {
  const path = programSocket(home);
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
  await Bun.write(path, '');
  await open();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(path, '..')).mode & 0o777).toBe(0o700);
  const answer = await fetch('http://program/iterMessages', {
    unix: path,
    method: 'POST',
    body: '{}',
  });
  expect(answer.status).toBe(404);
});

test('StitchMux learns the command and where the service answers, one time, and a removal takes that back', async () => {
  const folder = join(home, '.config', 'stitchmux');
  const file = join(folder, 'programs', 'stitchgram.json');
  const program = join(home, '.local', 'bin', 'stitchgram');
  // StitchMux can come later and finds the file then.
  expect(existsSync(folder)).toBe(false);
  expect(await listInStitchMux(program, home)).toEqual({ status: 'registered' });
  expect(await listInStitchMux(program, home)).toEqual({ status: 'unchanged' });
  // The file of an earlier version has no command.
  writeFileSync(file, JSON.stringify({ name: 'StitchGram', socket: '/earlier' }));
  expect(await listInStitchMux(program, home)).toEqual({ status: 'registered' });
  expect(await listInStitchMux(program, home)).toEqual({ status: 'unchanged' });
  expect(readdirSync(join(folder, 'programs'))).toEqual(['stitchgram.json']);
  const said = JSON.parse(readFileSync(file, 'utf8'));
  expect(said).toEqual({
    name: 'StitchGram',
    command: [program],
    socket: programSocket(home),
    icon: join(home, '.local/state/stitchgram/icon.webp'),
  });
  expect(readFileSync(said.icon).subarray(8, 12).toString()).toBe('WEBP');
  // Another installation has put its own file there.
  expect(unlistFromStitchMux('/opt/other/stitchgram', home)).toEqual({
    status: 'of-another',
  });
  expect(existsSync(file)).toBe(true);
  expect(unlistFromStitchMux(program, home)).toEqual({ status: 'removed' });
  expect(existsSync(file)).toBe(false);
  expect(unlistFromStitchMux(program, home)).toEqual({ status: 'absent' });
  expect(existsSync(join(folder, 'programs'))).toBe(false);
});

test('a list that cannot be written is an answer with a reason, and a missing picture does not matter', async () => {
  const program = join(home, '.local', 'bin', 'stitchgram');
  const list = join(home, '.config', 'stitchmux', 'programs');
  mkdirSync(join(list, '..'), { recursive: true });
  writeFileSync(list, 'a file');
  const failed = { status: 'failed' as const, reason: expect.stringContaining(list) };
  expect(await listInStitchMux(program, home)).toEqual(failed);
  expect(unlistFromStitchMux(program, home)).toEqual(failed);
  expect(readFileSync(list, 'utf8')).toBe('a file');
  rmSync(list);
  rmSync(join(home, '.local/state/stitchgram'), { recursive: true });
  writeFileSync(join(home, '.local/state/stitchgram'), 'a file');
  expect(await listInStitchMux(program, home)).toEqual({ status: 'registered' });
  expect(JSON.parse(readFileSync(join(list, 'stitchgram.json'), 'utf8'))).toEqual({
    name: 'StitchGram',
    command: [program],
    socket: programSocket(home),
  });
});

test('a home folder whose socket path exceeds the unix limit fails cleanly without throwing', async () => {
  const deepHome = join(home, 'a'.repeat(90));
  const program = join(deepHome, '.local', 'bin', 'stitchgram');
  expect(await listInStitchMux(program, deepHome)).toEqual({
    status: 'failed',
    reason: expect.stringContaining('sun_path'),
  });
  expect(unlistFromStitchMux(program, deepHome)).toEqual({ status: 'absent' });
});

test('batch sendMessages approvals format shared and per-recipient details and Touch ID reasons cleanly', () => {
  const sharedBatch: Approval = {
    ...waiting,
    id: 'batch-1',
    key: { id: 'operator', name: 'Antigravity · base' },
    account: '100',
    caller: { agent: 'Antigravity', project: 'base', session: 'm5:base-3' },
    operation: 'sendMessages',
    outsideAllowlist: true,
    items: [
      {
        chat: { id: '1', title: 'WeDo', username: 'wedo' },
        message: 'Rate for 200?',
        outsideAllowlist: true,
      },
      {
        chat: { id: '2', title: 'Tet', username: 'tet' },
        message: 'Rate for 200?',
        outsideAllowlist: true,
      },
      {
        chat: { id: '3', title: 'Bull', username: null },
        message: 'Rate for 200?',
        outsideAllowlist: false,
      },
    ],
    fields: [{ name: 'purpose', value: 'Ask exchange rates' }],
    messages: [],
  };
  const sharedAsk = askOf(sharedBatch, 'main', { decidable: true, deciding: false });
  expect(sharedAsk).toMatchObject({
    request: 'Send 3 messages: Ask exchange rates',
    site: 'WeDo, Tet, +1 more',
    details: [
      { label: 'Message', value: 'Rate for 200?' },
      { label: 'Recipients (3)', value: 'WeDo (@wedo) [new], Tet (@tet) [new], Bull' },
      { label: 'Caller', value: 'Antigravity · base · m5:base-3' },
    ],
  });
  expect(reasonOf(sharedBatch)).toBe(
    'allow sending to 3 chats (WeDo, Tet, +1 more): Rate for 200?',
  );

  const distinctBatch: Approval = {
    ...sharedBatch,
    id: 'batch-2',
    items: [
      {
        chat: { id: '1', title: 'WeDo', username: 'wedo' },
        message: 'Hi WeDo',
        outsideAllowlist: true,
      },
      {
        chat: { id: '2', title: 'Tet', username: 'tet' },
        message: 'Hi Tet',
        outsideAllowlist: false,
      },
    ],
  };
  const distinctAsk = askOf(distinctBatch, 'work', { decidable: true, deciding: false });
  expect(distinctAsk.details).toEqual([
    { label: 'WeDo (@wedo) [new]', value: 'Hi WeDo' },
    { label: 'Tet (@tet)', value: 'Hi Tet' },
    { label: 'Caller', value: 'Antigravity · base · m5:base-3' },
  ]);
  expect(reasonOf(distinctBatch)).toBe('allow sending 2 messages (WeDo, Tet)');
});

test('code from a checkout is in no list', async () => {
  expect(await listThisProgram()).toEqual({ status: 'not-installed' });
});
