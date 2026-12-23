import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountSessions, type SessionStore } from '../core/session';
import type { Installation } from './setup';
import { uninstall } from './uninstall';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-uninstall-'));
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=fixture\nAPI_PORT=1\n');
  writeFileSync(join(root, 'session.txt'), 'fixture session', { mode: 0o600 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const installation = (): Installation => ({
  root,
  sessions: accountSessions(root, 'linux'),
  manager: null,
  signal: new AbortController().signal,
  ready: async () => true,
  users: async () => new Map(),
  person: {
    keys: () => Promise.reject(new Error('asked')),
    ask: () => Promise.reject(new Error('asked')),
    show() {},
  },
  signIn: () => Promise.reject(new Error('signed in')),
});
const parts = (calls: string[]) => [
  {
    name: 'background service',
    remove: async () => {
      calls.push(existsSync(join(root, 'session.txt')) ? 'signed in' : 'signed out');
    },
  },
  { name: 'app', remove: () => false },
];
const keeps = () => [root, join(root, 'missing')];

test('a sign-out that Telegram does not confirm removes nothing', async () => {
  const calls: string[] = [];
  const endSession = () => Promise.reject(new Error('no answer'));
  await expect(
    uninstall(installation(), { endSession, parts: parts(calls), keeps: keeps() }),
  ).rejects.toThrow('no answer');
  expect(calls).toEqual([]);
  expect(existsSync(join(root, 'session.txt'))).toBe(true);
});

test('the accounts sign out before the first part goes', async () => {
  const calls: string[] = [];
  const endSession = async ({ session }: { session: SessionStore }) => {
    await session.remove();
    return 'ended' as const;
  };
  expect(
    await uninstall(installation(), { endSession, parts: parts(calls), keeps: keeps() }),
  ).toEqual({ removed: ['background service'], kept: [root], signedIn: [] });
  expect(calls).toEqual(['signed out']);
});

test('without the sign-out the answer names the accounts that still work', async () => {
  expect(
    await uninstall(installation(), { parts: parts([]), keeps: keeps() }),
  ).toMatchObject({ signedIn: ['main'] });
});
