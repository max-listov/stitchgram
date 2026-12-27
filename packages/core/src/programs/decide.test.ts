import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from 'stitchkit/http';
import { followLiveFeed } from 'stitchkit/live';
import { createServer, implement } from 'stitchkit/server';
import { createMacosOwnerAsks } from 'stitchkit/service-host/macos';
import type { MacosOwnerAskState } from 'stitchkit/service-host/macos/contract';
import { createTestMac } from 'stitchkit/testing/macos';
import { ChatKeyStore } from '../access/key-store';
import { ownerAsksContract, ownerAsksService } from '../access/owner-asks';
import { ActivityStore } from '../activity/store';
import { APP } from '../macos/app/identity';
import { place } from '../macos/app/install';
import { outsideDecision } from './decide';
import { openProgramSocket } from './socket';
import { agentSteps } from './steps';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The service with one write that waits, and StitchMux at its socket. Nothing here asks a real person. */
async function open() {
  // The path of a socket has a limit of about a hundred characters.
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sg-')));
  const mac = createTestMac();
  const bundlePath = join(home, `${APP.name}.app`);
  const executable = join(bundlePath, 'Contents', 'MacOS', APP.executable);
  const owner = createMacosOwnerAsks({
    app: { ...place(bundlePath), runner: mac.runner },
    teamIdentifier: mac.team,
    startMs: 300,
  });
  const store = new ActivityStore(':memory:');
  const keys = new ChatKeyStore(':memory:');
  const { key } = keys.issue(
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
  const { id } = keys.ask(key.id, {
    operation: 'sendMessage',
    chat: { id: '501', title: 'Nina', username: null },
    input: { channel: '501', message: 'See you\n at ten' },
    fields: [{ name: 'message', value: 'See you\n at ten' }],
    messages: [],
    conversation: 'one',
  });
  const decided: unknown[] = [];
  const steps = agentSteps({
    store,
    owner,
    approvals: () => keys.approvals(),
    accountOf: () => 'main',
    chat: () => null,
    desktop: {
      openLink: () => Promise.resolve(true),
      openRequest: () => Promise.resolve(true),
      decide: outsideDecision({
        owner,
        store: keys,
        decide: async (input, by) => {
          keys.decide(input.id, input.allow);
          decided.push({ ...input, by: by?.pid });
        },
      }),
    },
  });
  const path = join(home, 'owner.sock');
  const socket = await openProgramSocket(path, [
    ...steps.services,
    ownerAsksService(owner),
  ]);
  cleanups.push(async () => {
    steps.close();
    owner.close();
    await socket.close();
    store.close();
    keys.close();
    rmSync(home, { recursive: true, force: true });
  });
  /** Allow or Deny in StitchMux. `signal` is the person who closes the card. */
  const press = async (allow: boolean, signal?: AbortSignal) => {
    const answer = await fetch('http://program/access/ask/decide', {
      unix: path,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, profileId: 'main', allow }),
      signal,
    });
    return answer.json();
  };
  /** The installed app. The process of this test has another program, so the check gets the one of the app. */
  async function app() {
    const pid = 4242;
    mkdirSync(join(executable, '..'), { recursive: true });
    mac.processes.set(pid, {
      command: executable,
      signature: { identifier: APP.bundleId, team: mac.team, runtime: true },
    });
    const peer = { pid, uid: 501, pidVersion: null, executable, name: APP.executable };
    const server = createServer({
      hostname: '127.0.0.1',
      port: 0,
      services: [
        implement(ownerAsksContract, {
          asks: () => owner.asks(peer),
          answer: ({ input }) => owner.answer(peer, input),
        }),
      ],
      logging: false,
    });
    const client = createClient(ownerAsksContract, { baseUrl: server.url.toString() });
    const feed = followLiveFeed<MacosOwnerAskState, MacosOwnerAskState>({
      open: (signal) => client.asks.withOptions({ signal }),
      apply: (_, change) => change,
    });
    cleanups.push(async () => {
      feed.close();
      await server.shutdown({ gracePeriodMs: 200, forceTimeoutMs: 200 });
    });
    await feed.ready();
    const heard = async (there: boolean) => {
      for (;;) {
        const ask = feed.getSnapshot().state?.ask;
        if (!!ask === there) return ask;
        await Bun.sleep(5);
      }
    };
    return {
      heard,
      async answer(answer: 'confirmed' | 'declined' | 'failed') {
        const ask = await heard(true);
        await client.answer({ id: ask?.id ?? '', answer });
      },
    };
  }
  const state = () => keys.decision(id)?.state;
  return { id, keys, owner, decided, path, press, app, state };
}

test('Allow waits for the owner, and then the service decides one time', async () => {
  const { id, owner, decided, press, app, state } = await open();
  const { heard, answer } = await app();
  const first = press(true);
  expect(await heard(true)).toMatchObject({
    reason: 'allow “Send message” in Nina: See you at ten',
  });
  expect([owner.isAsking(id), state(), decided]).toEqual([true, 'waiting', []]);
  // A second press opens no second question, and one answer decides one time.
  expect(await press(true)).toEqual({ asked: true });
  await answer('confirmed');
  expect(await first).toEqual({ asked: true });
  expect(decided).toEqual([{ id, allow: true, by: process.pid }]);
  expect([owner.isAsking(id), state()]).toEqual([false, 'running']);
});

test('without a yes the write waits, and the owner can be asked again', async () => {
  const { decided, press, app, state } = await open();
  const { heard, answer } = await app();
  const first = press(true);
  await answer('declined');
  expect(await first).toEqual({ asked: true });
  await heard(false);
  // macOS could not show the question: the person has to go to the app.
  const second = press(true);
  await answer('failed');
  expect(await second).toEqual({ asked: false });
  expect([state(), decided]).toEqual(['waiting', []]);
});

test('Deny after Allow takes the question back and needs no owner', async () => {
  const { id, decided, press, app, state } = await open();
  const { heard } = await app();
  const card = new AbortController();
  const first = press(true, card.signal).catch(() => 'left');
  await heard(true);
  card.abort();
  expect(await press(false)).toEqual({ asked: true });
  expect(await first).toBe('left');
  expect(await heard(false)).toBeNull();
  expect([state(), decided]).toEqual(['denied', [{ id, allow: false, by: process.pid }]]);
});

test('the question ends when the card is closed or the write is over', async () => {
  const { id, keys, decided, press, app, state } = await open();
  const { heard } = await app();
  const card = new AbortController();
  const first = press(true, card.signal).catch(() => 'left');
  await heard(true);
  card.abort();
  await heard(false);
  expect([await first, state()]).toEqual(['left', 'waiting']);

  const second = press(true);
  await heard(true);
  keys.withdraw(keys.approvals()[0]?.key.id ?? '', id);
  expect(await second).toEqual({ asked: true });
  await heard(false);
  expect([state(), decided]).toEqual(['withdrawn', []]);
});

test('without the app only Deny works, and another program neither hears nor answers', async () => {
  const { decided, path, press, state } = await open();
  const said = await Promise.all([
    fetch('http://program/ownerAsks/asks', { unix: path }),
    fetch('http://program/ownerAsks/answer', {
      unix: path,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: crypto.randomUUID(), answer: 'confirmed' }),
    }),
  ]);
  for (const answer of said) {
    expect(answer.status).toBe(403);
    expect(await answer.text()).toContain('OWNER_APP_REQUIRED');
  }
  expect(await press(true)).toEqual({ asked: false });
  expect([state(), decided]).toEqual(['waiting', []]);
  expect(await press(false)).toEqual({ asked: true });
  expect(state()).toBe('denied');
});
