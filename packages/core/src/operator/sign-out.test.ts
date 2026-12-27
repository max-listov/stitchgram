import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Api, TelegramClient } from 'teleproto';
import { RPCError } from 'teleproto/errors';
import { StringSession } from 'teleproto/sessions';
import { accountSessions, type SessionStore } from '../core/session';
import type { ServiceManager } from '../host/managed';
import { managedOperatorKey } from '../server/operator-key';
import { endSession } from './end-session';
import type { Installation } from './setup';
import { rotateKey, signOut } from './sign-out';

const never = new AbortController().signal;
const keys = { apiId: 1, apiHash: 'fixture' };
let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-sign-out-'));
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=fixture\nAPI_PORT=1\n');
  for (const name of ['session.txt', 'session.work.txt'])
    writeFileSync(join(root, name), 'fixture session', { mode: 0o600 });
  for (const name of ['watch.json', 'watch.work.json', 'events.work.json'])
    writeFileSync(join(root, name), '{}');
  writeFileSync(
    join(root, 'accounts.json'),
    JSON.stringify({ accounts: [{ name: 'work' }] }),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const has = (name: string) => existsSync(join(root, name));

function installation(
  calls: string[],
  state = { installed: true, running: true },
): Installation {
  const note = (name: string, over: Partial<typeof state>) => async () => {
    calls.push(name);
    Object.assign(state, over);
    return {};
  };
  const manager: ServiceManager = {
    async install() {
      calls.push('install');
      state.running = true;
      return { action: 'updated' };
    },
    restart: note('restart', {}),
    stop: note('stop', { running: false }),
    async uninstall() {
      await note('uninstall', { installed: false, running: false })();
      return { serviceRemoved: true };
    },
    status: async () => ({ ...state, startsAtBoot: true, unfinished: false }),
  };
  const silent = {
    keys: () => Promise.reject(new Error('asked')),
    ask: () => Promise.reject(new Error('asked')),
    show() {},
  };
  return {
    root,
    sessions: accountSessions(root, 'linux'),
    manager,
    person: silent,
    signal: never,
    ready: async () => true,
    users: async () => new Map(),
    signIn: () => Promise.reject(new Error('signed in')),
  };
}
const left = () => ['session.txt', 'session.work.txt'].filter(has);
/** Ends sessions like the real one, except the accounts that Telegram does not answer for. */
const ending =
  (silentAbout: string[] = []) =>
  async ({ session }: { session: SessionStore }) => {
    const before = [...left()];
    await session.remove();
    const gone = before.find((name) => !left().includes(name)) ?? '';
    if (silentAbout.includes(gone)) {
      writeFileSync(join(root, gone), 'fixture session', { mode: 0o600 });
      throw new Error('no answer');
    }
    return 'ended' as const;
  };

test('another account is signed out and forgotten, and the service runs again without it', async () => {
  const calls: string[] = [];
  expect(await signOut(installation(calls), ['work'], ending())).toEqual({
    accounts: [{ account: 'work', result: 'ended' }],
    service: 'running',
    signedIn: ['main'],
  });
  expect(calls).toEqual(['stop', 'install']);
  expect(
    [
      'session.work.txt',
      'watch.work.json',
      'events.work.json',
      'session.txt',
      'watch.json',
    ].map(has),
  ).toEqual([false, false, false, true, true]);
  expect(JSON.parse(readFileSync(join(root, 'accounts.json'), 'utf8'))).toEqual({
    accounts: [],
  });
});

test('an account without a session is only forgotten, and the main one is not', async () => {
  rmSync(join(root, 'session.work.txt'));
  const asked = () => Promise.reject(new Error('asked Telegram'));
  expect(await signOut(installation([]), ['work'], asked)).toEqual({
    accounts: [{ account: 'work', result: 'already-ended' }],
    service: 'running',
    signedIn: ['main'],
  });
  expect(JSON.parse(readFileSync(join(root, 'accounts.json'), 'utf8'))).toEqual({
    accounts: [],
  });
  rmSync(join(root, 'session.txt'));
  for (const name of ['main', 'work'])
    await expect(signOut(installation([]), [name], asked)).rejects.toMatchObject({
      code: 'NOT_SIGNED_IN',
    });
});

test('without the main account nothing starts the service again', async () => {
  const calls: string[] = [];
  expect(await signOut(installation(calls), ['main'], ending())).toMatchObject({
    service: 'removed',
    signedIn: ['work'],
  });
  expect(calls).toEqual(['stop', 'uninstall']);
  expect([has('session.txt'), has('session.work.txt')]).toEqual([false, true]);
});

test('a failure keeps the main account and brings the service back', async () => {
  const calls: string[] = [];
  await expect(
    signOut(installation(calls), ['main', 'work'], ending(['session.txt'])),
  ).rejects.toThrow('no answer');
  expect(calls).toEqual(['stop', 'install']);
  expect([has('session.txt'), has('session.work.txt')]).toEqual([true, false]);
  await expect(signOut(installation([]), ['work'], ending())).rejects.toMatchObject({
    code: 'NOT_SIGNED_IN',
  });
});

class Answering extends TelegramClient {
  destroyed = false;
  constructor() {
    super(new StringSession(''), 1, 'fixture', {});
  }
  override async connect() {
    return true;
  }
  override async destroy() {
    this.destroyed = true;
  }
}
async function end(answer: () => Promise<Api.auth.LoggedOut>, signal = never) {
  const client = new Answering();
  const invoke = spyOn(client, 'invoke').mockImplementation(answer);
  const session = accountSessions(root, 'linux')('main');
  const result = await endSession({ session, keys, signal }, () => client).catch(
    (error: unknown) => error,
  );
  expect(client.destroyed).toBe(true);
  expect(invoke.mock.calls[0]?.[0]).toBeInstanceOf(Api.auth.LogOut);
  return { result, kept: await session.exists() };
}

test('a file that others can read does not block the sign-out', async () => {
  chmodSync(join(root, 'session.txt'), 0o644);
  expect(
    await end(async () => {
      throw new RPCError('AUTH_KEY_DUPLICATED', new Api.auth.LogOut(), 406);
    }),
  ).toEqual({ result: 'already-ended', kept: false });
});

test('the session goes only after Telegram answers', async () => {
  expect(await end(async () => new Api.auth.LoggedOut({}))).toEqual({
    result: 'ended',
    kept: false,
  });
});

test('a session that ended on the phone is deleted here', async () => {
  expect(
    await end(async () => {
      throw new RPCError('AUTH_KEY_UNREGISTERED', new Api.auth.LogOut(), 401);
    }),
  ).toEqual({ result: 'already-ended', kept: false });
});

test('a lost connection, another refusal and a silent Telegram keep the file', async () => {
  for (const error of [
    new Error('socket closed'),
    new RPCError('FLOOD', new Api.auth.LogOut(), 420),
  ])
    expect(
      await end(async () => {
        throw error;
      }),
    ).toMatchObject({ result: { code: 'SIGN_OUT_UNCONFIRMED' }, kept: true });
  expect(await end(() => new Promise(() => {}), AbortSignal.timeout(20))).toMatchObject({
    result: { code: 'SIGN_OUT_UNCONFIRMED' },
    kept: true,
  });
});

const profiles = () => join(root, '.config/stitchgram/profiles');
const tokenOf = (name: string) =>
  JSON.parse(readFileSync(join(profiles(), `${name}.json`), 'utf8')).token;

test('a new operator key replaces the previous one and names the profiles that still have it', async () => {
  const before = managedOperatorKey('', 1, root);
  writeFileSync(
    join(profiles(), 'laptop.json'),
    JSON.stringify({ url: 'http://127.0.0.1:1', token: before }),
  );
  writeFileSync(
    join(profiles(), 'agent.json'),
    JSON.stringify({ url: 'http://127.0.0.1:1', token: 'tgk_other' }),
  );
  writeFileSync(join(profiles(), 'broken.json'), '{');
  const calls: string[] = [];
  expect(await rotateKey(installation(calls), '', root)).toEqual({
    otherProfiles: ['laptop'],
  });
  expect(calls).toEqual(['stop', 'install']);
  const after = managedOperatorKey('', 1, root);
  expect(after).not.toBe(before);
  expect(tokenOf('local')).toBe(after);
  expect(statSync(join(root, '.config/stitchgram/operator.key')).mode & 0o777).toBe(
    0o600,
  );
});

test('an interrupted key change ends with the next start of the service', () => {
  const local = () => join(profiles(), 'local.json');
  const before = managedOperatorKey('', 1, root);
  // The profile is empty and the key file is still the previous one.
  writeFileSync(local(), JSON.stringify({ url: 'http://127.0.0.1:1', token: '' }));
  expect(managedOperatorKey('', 1, root)).toBe(before);
  expect(tokenOf('local')).toBe(before);
  // The key file is new and the profile is still empty.
  const next = 'n'.repeat(43);
  writeFileSync(local(), JSON.stringify({ url: 'http://127.0.0.1:1', token: '' }));
  writeFileSync(join(root, '.config/stitchgram/operator.key'), next);
  expect(managedOperatorKey('', 1, root)).toBe(next);
  expect(tokenOf('local')).toBe(next);
});

test('a configured key is not replaced here, and a short one stops the start', async () => {
  const calls: string[] = [];
  await expect(
    rotateKey(installation(calls), 'k'.repeat(32), root),
  ).rejects.toMatchObject({ code: 'KEY_IS_CONFIGURED' });
  writeFileSync(
    join(root, '.env'),
    `TG_API_ID=1\nTG_API_HASH=a\nAPI_AUTH_TOKEN=${'k'.repeat(32)}\n`,
  );
  await expect(rotateKey(installation(calls), '', root)).rejects.toMatchObject({
    code: 'KEY_IS_CONFIGURED',
  });
  expect(calls).toEqual([]);
  expect(managedOperatorKey('k'.repeat(32), 1, root)).toBe('k'.repeat(32));
  expect(() => managedOperatorKey('short', 1, root)).toThrow('at least 32 characters');
});
