import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AuthKey } from 'teleproto/crypto/AuthKey';
import { StringSession } from 'teleproto/sessions';
import { environment } from '../env';
import { serviceLogPath } from '../macos/service-log';
import { MARKER } from '../testing/failure-markers';

/** The service of a checkout keeps its state in that checkout, so each test runs a copy of the sources with its own home. */
const core = resolve(import.meta.dir, '../..');
const mac = process.platform === 'darwin';
let root = '';
let log = '';
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-start-'));
  const copy = join(root, 'packages', 'core');
  mkdirSync(copy, { recursive: true });
  for (const name of ['src', 'package.json', 'tsconfig.json'])
    cpSync(join(core, name), join(copy, name), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  cpSync(join(core, '../../scripts/install.sh'), join(root, 'scripts', 'install.sh'));
  symlinkSync(join(core, 'node_modules'), join(copy, 'node_modules'));
  const saved = new StringSession('');
  saved.setDC(2, '192.0.2.1', 443);
  const key = new AuthKey();
  await key.setKey(Buffer.alloc(256, 1));
  saved.setAuthKey(key);
  writeFileSync(join(root, 'session.txt'), saved.save(), { mode: 0o600 });
  log = serviceLogPath(root);
  mkdirSync(join(log, '..'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Starts the copy like launchd does. With `until`, a stop follows as soon as the log has that text. */
async function service(
  telegram: 'silent' | 'crash' | 'ready' | 'locked',
  {
    port = 39_471,
    until,
    entry = 'server/index.ts',
  }: { port?: number; until?: string; entry?: string } = {},
) {
  writeFileSync(
    join(root, '.env'),
    `TG_API_ID=1\nTG_API_HASH=fixture\nAPI_PORT=${port}\n`,
    { mode: 0o600 },
  );
  const source = join(root, 'packages', 'core', 'src');
  writeFileSync(log, '');
  chmodSync(log, 0o644);
  const output = openSync(log, 'a');
  const child = Bun.spawn(
    [
      process.execPath,
      '--preload',
      join(source, 'testing/fixture-telegram.ts'),
      join(source, entry),
      ...(entry.startsWith('cli') ? ['serve'] : []),
    ],
    {
      cwd: root,
      env: { PATH: environment.PATH, HOME: root, FIXTURE_TELEGRAM: telegram },
      stdin: 'ignore',
      stdout: output,
      stderr: output,
      timeout: 20_000,
    },
  );
  const text = () => readFileSync(log, 'utf8');
  let asked = 0;
  let waited = false;
  while (until && !asked && child.exitCode === null && child.signalCode === null) {
    if (text().includes(until)) {
      if (telegram === 'locked') await Bun.sleep(1_000);
      waited = child.exitCode === null;
      asked = Date.now();
      child.kill('SIGTERM');
    } else await Bun.sleep(20);
  }
  const code = await child.exited;
  closeSync(output);
  return {
    code,
    signal: child.signalCode,
    text: text(),
    waited,
    stoppedInMs: Date.now() - asked,
  };
}

test('a stop ends a start that waits for Telegram, and the log is private', async () => {
  const { code, signal, text } = await service('silent', {
    until: 'fixture: connecting',
  });
  expect({ code, signal }).toEqual({ code: 0, signal: null });
  expect(text).toContain('application stopped');
  expect(existsSync(join(root, 'session.txt'))).toBe(true);
  if (mac) expect((statSync(log).mode & 0o777).toString(8)).toBe('600');
}, 30_000);

test('an unexpected error ends the service, and the log has its place and not its text', async () => {
  const { code, text } = await service('crash');
  expect(code).toBe(1);
  expect(text).toMatch(
    /ERR stitchgram:server service ended by an unexpected error .*Error at fixture-telegram\.ts:\d+/,
  );
  expect(text).not.toContain(MARKER);
}, 30_000);

test('the file of an earlier version stays until the service is ready', async () => {
  const other = Bun.serve({
    port: 0,
    idleTimeout: 1,
    hostname: '127.0.0.1',
    fetch: () => new Response('busy'),
  });
  const { port } = other;
  try {
    expect((await service('ready', { port })).code).toBe(1);
  } finally {
    await other.stop(true);
  }
  expect(existsSync(join(root, 'session.txt'))).toBe(true);
  const { code, text } = await service('ready', { port, until: 'server started' });
  expect({ code, text }).toMatchObject({ code: 0 });
  expect(existsSync(join(root, 'session.txt'))).toBe(!mac);
  expect((await service('ready', { port, until: 'server started' })).code).toBe(0);
}, 60_000);

test.if(mac)(
  'a locked keychain makes the service wait and not ask again and again',
  async () => {
    const { text, waited, stoppedInMs } = await service('locked', {
      until: 'service did not start',
    });
    expect(text).toContain('SESSION_LOCKED');
    expect(waited).toBe(true);
    expect(stoppedInMs).toBeLessThan(5_000);
  },
  30_000,
);

test('a wrong configuration is explained in the log', async () => {
  writeFileSync(
    join(root, 'accounts.json'),
    JSON.stringify({ accounts: [{ name: 'work' }, { name: 'work' }] }),
  );
  const { code, text } = await service('silent', { entry: 'cli/index.ts' });
  expect(code).not.toBe(0);
  expect(text).toContain('accounts.json names work twice');
}, 30_000);
