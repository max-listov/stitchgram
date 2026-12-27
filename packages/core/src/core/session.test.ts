import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accountSessions,
  fileSession,
  keychainSession,
  sessionRejection,
} from './session';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-session-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => error,
  );

test('on Linux each account has a private file', async () => {
  const sessions = accountSessions(root, 'linux');
  expect([await sessions('main').exists(), await sessions('main').read()]).toEqual([
    false,
    '',
  ]);
  await sessions('main').write('first');
  await sessions('work').write('second');
  expect(readdirSync(root).sort()).toEqual(['session.txt', 'session.work.txt']);
  expect(statSync(join(root, 'session.txt')).mode & 0o777).toBe(0o600);
  expect([await sessions('main').read(), await sessions('work').read()]).toEqual([
    'first',
    'second',
  ]);
  await sessions('main').remove();
  expect([await sessions('main').exists(), await sessions('work').exists()]).toEqual([
    false,
    true,
  ]);
});

test('a session that others can reach stops the service and not the sign-in that repairs it', async () => {
  const path = join(root, 'session.txt');
  const session = fileSession(path);
  writeFileSync(path, ' fixture-session \n');
  for (const mode of [0o644, 0o640, 0o604, 0o620]) {
    chmodSync(path, mode);
    const refused = await refusal(session.read());
    expect(sessionRejection(new Error('start failed', { cause: refused }))).toMatchObject(
      { code: 'SESSION_NOT_PRIVATE' },
    );
    expect(String(refused)).toMatch(/chmod 600 .*login$/);
    expect(String(refused)).not.toContain(root);
    expect(await session.read(true)).toBe('fixture-session');
  }
  await session.write('fixture-session');
  expect(await session.read()).toBe('fixture-session');
  expect(await refusal(fileSession(root).read(true))).toMatchObject({
    code: 'SESSION_MISSING',
  });
});

test('a session moves into the keychain, and its file stays until the service is ready', async () => {
  const path = join(root, 'session.txt');
  writeFileSync(path, 'fixture-session', { mode: 0o600 });
  const kept = new Map<string, string>();
  let refuse = true;
  const secrets = {
    get: async ({ name }: { name: string }) => kept.get(name) ?? null,
    async set({ name, value }: { name: string; value: string }) {
      if (refuse) throw new Error('locked');
      kept.set(name, value);
    },
    delete: async ({ name }: { name: string }) => kept.delete(name),
  };
  const session = keychainSession('main', fileSession(path), secrets);
  expect(await session.read()).toBe('fixture-session');
  const refused = await refusal(session.write('fixture-session'));
  expect(refused).toMatchObject({ code: 'SESSION_LOCKED' });
  expect(String(refused)).not.toContain('fixture-session');
  expect(existsSync(path)).toBe(true);
  refuse = false;
  await session.write('fixture-session');
  expect([existsSync(path), kept.get('main')]).toEqual([true, 'fixture-session']);
  await session.forgetEarlier();
  expect([existsSync(path), await session.read()]).toEqual([false, 'fixture-session']);
  // The same session again needs no write, so macOS keeps the item as it is.
  refuse = true;
  await session.write('fixture-session');
});

test.if(process.platform === 'darwin')(
  'a foreign HOME without a keychain refuses cleanly in CLI without opening macOS Keychain dialogs',
  async () => {
    const probe = `
      import { accountSessions, hasUserKeychain } from ${JSON.stringify(join(import.meta.dir, 'session.ts'))};
      const session = accountSessions(${JSON.stringify(root)}, 'darwin')('main');
      const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof Error && 'code' in e ? e.code : String(e)));
      console.log(JSON.stringify({
        hasKeychain: await hasUserKeychain(),
        exists: await session.exists(),
        check: await codeOf(session.check()),
        read: await codeOf(session.read()),
        write: await codeOf(session.write('token')),
        remove: await codeOf(session.remove()),
      }));
    `;
    const child = Bun.spawn([process.execPath, '-e', probe], {
      env: { PATH: '/usr/bin:/bin', HOME: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [output, errors, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect([code, errors]).toEqual([0, '']);
    expect(JSON.parse(output)).toEqual({
      hasKeychain: false,
      exists: false,
      check: 'SESSION_LOCKED',
      read: 'SESSION_LOCKED',
      write: 'SESSION_LOCKED',
      remove: 'SESSION_LOCKED',
    });
  },
  15_000,
);

test.if(process.platform === 'darwin')(
  'a real keychain keeps the session, also while it is locked',
  async () => {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, '..', 'testing', 'fixture-keychain.ts')],
      {
        env: { PATH: '/usr/bin:/bin', HOME: root },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [output, errors] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(errors).toBe('');
    expect(JSON.parse(output)).toEqual({
      empty: [false, ''],
      earlier: [true, 'from the earlier file', true],
      moved: [true, 'from the earlier file', false],
      other: [false, ''],
      check: ['done', false],
      withoutSecret: true,
      locked: [true, 'SESSION_LOCKED', 'SESSION_LOCKED', 'SESSION_LOCKED'],
      unlocked: 'from the earlier file',
      removed: [false, ''],
    });
  },
  30_000,
);
