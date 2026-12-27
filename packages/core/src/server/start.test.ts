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

/** On Linux the service of a checkout keeps its state there, so each test runs a copy of the sources with its own home. */
const core = resolve(import.meta.dir, '../..');
const mac = process.platform === 'darwin';
let root = '';
let state = '';
let log = '';
beforeEach(async () => {
  // The path of a socket has a limit of about a hundred characters.
  root = mkdtempSync(join(tmpdir(), 'sg-'));
  const copy = join(root, 'packages', 'core');
  mkdirSync(copy, { recursive: true });
  for (const name of ['src', 'package.json', 'tsconfig.json'])
    cpSync(join(core, name), join(copy, name), { recursive: true });
  cpSync(
    join(core, '../../docs/brand/stitchgram-mark.webp'),
    join(root, 'docs', 'brand', 'stitchgram-mark.webp'),
  );
  symlinkSync(join(core, 'node_modules'), join(copy, 'node_modules'));
  state = mac ? join(root, '.config', 'stitchgram') : root;
  mkdirSync(state, { recursive: true });
  const saved = new StringSession('');
  saved.setDC(2, '192.0.2.1', 443);
  const key = new AuthKey();
  await key.setKey(Buffer.alloc(256, 1));
  saved.setAuthKey(key);
  writeFileSync(join(state, 'session.txt'), saved.save(), { mode: 0o600 });
  log = serviceLogPath(root);
  mkdirSync(join(log, '..'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Where the environment of an agent collects what the commands did. */
const steps = () => join(root, 'steps.jsonl');

/** Another run of these tests on this computer can hold any fixed port. */
function freePort(): number {
  const probe = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  const { port } = probe;
  probe.stop(true);
  if (port === undefined) throw new Error('no free port');
  return port;
}

/** Starts the copy like launchd does. With `until`, a stop follows as soon as the log has that text. */
async function service(
  telegram: 'silent' | 'crash' | 'ready' | 'locked',
  {
    port = freePort(),
    until,
    entry = 'server/index.ts',
    meanwhile,
  }: {
    port?: number;
    until?: string;
    entry?: string;
    /** Runs once `until` is in the log, before the stop. */
    meanwhile?: () => Promise<void>;
  } = {},
) {
  writeFileSync(
    join(state, '.env'),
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
      env: {
        PATH: environment.PATH,
        HOME: root,
        FIXTURE_TELEGRAM: telegram,
        STITCHKIT_STEPS: steps(),
      },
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
      try {
        await meanwhile?.();
      } catch (error) {
        // A failed check must not leave the service behind with its port.
        child.kill('SIGKILL');
        await child.exited;
        throw error;
      }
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
  expect(existsSync(join(state, 'session.txt'))).toBe(true);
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
    const second = await service('ready', { port });
    expect(second.code).not.toBe(0);
    expect(second.text).toContain(`The port ${port} cannot be used`);
    expect(second.text).not.toContain('Telegram');
    expect(existsSync(join(root, '.local/share/stitchgram'))).toBe(false);
  } finally {
    await other.stop(true);
  }
  expect(existsSync(join(state, 'session.txt'))).toBe(true);
  const { code, text } = await service('ready', { port, until: 'server started' });
  expect({ code, text }).toMatchObject({ code: 0 });
  expect(existsSync(join(state, 'session.txt'))).toBe(!mac);
  expect((await service('ready', { port, until: 'server started' })).code).toBe(0);
}, 60_000);

test('a started service answers the programs of its user, and a stop ends that', async () => {
  const run = join(root, '.local/state/stitchgram');
  const { code, text } = await service('ready', {
    until: 'server started',
    meanwhile: async () => {
      const answer = await fetch('http://program/activity/list', {
        unix: join(run, 'owner.sock'),
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversation: 'one' }),
      });
      expect(await answer.json()).toEqual({ entries: [], nextBefore: null });
    },
  });
  expect({ code, text }).toMatchObject({ code: 0 });
  expect(text).not.toContain('programs of this user');
  // The installer lists the program in StitchMux, and a start does not.
  expect(existsSync(join(root, '.config/stitchmux'))).toBe(false);
  expect(existsSync(join(run, 'owner.sock'))).toBe(false);
}, 30_000);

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

test('a running service is no step of a conversation, and a command that ends is one', async () => {
  const { code, text } = await service('ready', {
    entry: 'cli/index.ts',
    until: 'server started',
    // A step is written as the command starts.
    meanwhile: async () => expect(existsSync(steps())).toBe(false),
  });
  expect({ code, text }).toMatchObject({ code: 0 });
  expect(existsSync(steps())).toBe(false);
  const command = Bun.spawn(
    [
      process.execPath,
      join(root, 'packages/core/src/cli/index.ts'),
      ...['status', '--brief', '--json'],
    ],
    {
      env: { PATH: environment.PATH, HOME: root, STITCHKIT_STEPS: steps() },
      stdout: 'ignore',
      stderr: 'ignore',
    },
  );
  expect(await command.exited).toBe(0);
  const lines = readFileSync(steps(), 'utf8').trim().split('\n');
  expect(lines.map((line) => JSON.parse(line))).toMatchObject([
    { program: 'stitchgram', operation: 'status', state: 'running' },
    { state: 'succeeded' },
  ]);
}, 30_000);

test('a wrong configuration is explained in the log', async () => {
  writeFileSync(
    join(state, 'accounts.json'),
    JSON.stringify({ accounts: [{ name: 'work' }, { name: 'work' }] }),
  );
  const { code, text } = await service('silent', { entry: 'cli/index.ts' });
  expect(code).not.toBe(0);
  expect(text).toContain('accounts.json names work twice');
}, 30_000);
