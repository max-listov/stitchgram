import { afterEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAccounts, rememberAccount } from './config';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});
function fixture(accounts?: unknown[]) {
  const root = mkdtempSync(join(tmpdir(), 'stitchgram-accounts-'));
  roots.push(root);
  if (accounts) writeFileSync(join(root, 'accounts.json'), JSON.stringify({ accounts }));
  return root;
}

test('an installation with one account needs no new file and keeps its file names', () => {
  const root = fixture();
  expect(readAccounts(root)).toEqual([
    {
      name: 'main',
      recipientsFile: join(root, 'watch.json'),
      eventsFile: join(root, 'events.json'),
    },
  ]);
  expect(existsSync(join(root, 'accounts.json'))).toBe(false);
});

test('every other account has its own files', () => {
  const root = fixture([{ name: 'work' }]);
  expect(readAccounts(root)[1]).toEqual({
    name: 'work',
    recipientsFile: join(root, 'watch.work.json'),
    eventsFile: join(root, 'events.work.json'),
  });
});

test('the file of version 0.3.1 still names its accounts', () => {
  const root = fixture([{ name: 'work', sessionFile: 'session.work.txt' }]);
  expect(readAccounts(root).map(({ name }) => name)).toEqual(['main', 'work']);
});

test('a repeated name and a wrong name stop the start', () => {
  expect(() => readAccounts(fixture([{ name: 'work' }, { name: 'work' }]))).toThrow(
    'twice',
  );
  expect(() => readAccounts(fixture([{ name: 'main' }]))).toThrow();
  expect(() => readAccounts(fixture([{ name: '../work' }]))).toThrow();
});

test('a sign-in adds a new account once and leaves the main one and listed ones alone', () => {
  const root = fixture();
  rememberAccount(root, 'main');
  expect(existsSync(join(root, 'accounts.json'))).toBe(false);
  rememberAccount(root, 'work');
  rememberAccount(root, 'work');
  expect(JSON.parse(readFileSync(join(root, 'accounts.json'), 'utf8'))).toEqual({
    accounts: [{ name: 'work' }],
  });
  expect(statSync(join(root, 'accounts.json')).mode & 0o777).toBe(0o600);
});
