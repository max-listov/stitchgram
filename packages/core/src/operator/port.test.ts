import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountSessions } from '../core/session';
import type { ServiceManager } from '../host/managed';
import { changePort, withPort } from './port';
import { type Installation, portOf } from './setup';

let root = '';
const profiles = () => join(root, '.config/stitchgram/profiles');
const profile = (name: string, url: string) =>
  writeFileSync(
    join(profiles(), `${name}.json`),
    JSON.stringify({ url, token: `key of ${name}`, account: 'main' }),
  );
const saved = (name: string) =>
  JSON.parse(readFileSync(join(profiles(), `${name}.json`), 'utf8'));
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-port-'));
  mkdirSync(profiles(), { recursive: true });
  writeFileSync(
    join(root, '.env'),
    '# mine\nTG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=1\nOTHER=x\n',
    { mode: 0o600 },
  );
  profile('local', 'http://127.0.0.1:1');
  profile('agent', 'http://localhost:1');
  profile('server', 'https://example.com:1');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Starts only on the ports that it accepts. */
function installation(calls: string[], accepts: (port: number) => boolean): Installation {
  const state = { running: true };
  const manager: ServiceManager = {
    async install() {
      calls.push(`install ${portOf(root)}`);
      if (!accepts(portOf(root))) throw new Error('no answer');
      state.running = true;
      return { action: 'updated' };
    },
    async stop() {
      calls.push('stop');
      state.running = false;
      return {};
    },
    restart: async () => ({}),
    uninstall: async () => ({ serviceRemoved: true }),
    status: async () => ({
      installed: true,
      running: state.running,
      startsAtBoot: true,
      unfinished: false,
    }),
  };
  const asked = () => Promise.reject(new Error('asked'));
  return {
    root,
    sessions: accountSessions(root, 'linux'),
    manager,
    person: { keys: asked, ask: asked, show() {} },
    signIn: asked,
    ready: async () => true,
    users: async () => new Map(),
    signal: new AbortController().signal,
  };
}
function freePort() {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  const { port = 0 } = server;
  return { port, free: () => server.stop(true) };
}

test('the service, its profile and nothing else move to the new port', async () => {
  const { port, free } = freePort();
  await free();
  const calls: string[] = [];
  expect(
    await changePort(
      installation(calls, () => true),
      port,
      '',
      root,
    ),
  ).toEqual({ port, previousPort: 1, otherProfiles: ['agent'] });
  expect(calls).toEqual(['stop', `install ${port}`]);
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe(
    `# mine\nTG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=${port}\nOTHER=x\n`,
  );
  expect(statSync(join(root, '.env')).mode & 0o777).toBe(0o600);
  expect(saved('local')).toEqual({
    url: `http://127.0.0.1:${port}`,
    token: 'key of local',
    account: 'main',
  });
  expect([saved('agent').url, saved('server').url]).toEqual([
    'http://localhost:1',
    'https://example.com:1',
  ]);
});

test('a service that does not start on the new port comes back on the previous one', async () => {
  const { port, free } = freePort();
  await free();
  const calls: string[] = [];
  await expect(
    changePort(
      installation(calls, (at) => at === 1),
      port,
      '',
      root,
    ),
  ).rejects.toMatchObject({ code: 'PORT_NOT_CHANGED' });
  expect(calls).toEqual(['stop', `install ${port}`, 'stop', 'install 1']);
  expect([portOf(root), saved('local').url]).toEqual([1, 'http://127.0.0.1:1']);
});

test('a port in use, a port from the environment and a missing configuration stop nothing', async () => {
  const { port, free } = freePort();
  const calls: string[] = [];
  await expect(
    changePort(
      installation(calls, () => true),
      port,
      '',
      root,
    ),
  ).rejects.toMatchObject({ code: 'PORT_IN_USE' });
  await free();
  await expect(
    changePort(
      installation(calls, () => true),
      port,
      '4000',
      root,
    ),
  ).rejects.toMatchObject({ code: 'PORT_IS_CONFIGURED' });
  expect(
    await changePort(
      installation(calls, () => true),
      1,
      '',
      root,
    ),
  ).toMatchObject({ port: 1, previousPort: 1 });
  rmSync(join(root, '.env'));
  await expect(
    changePort(
      installation(calls, () => true),
      port,
      '',
      root,
    ),
  ).rejects.toMatchObject({ code: 'NOT_SET_UP' });
  expect(calls).toEqual([]);
});

test('the port is replaced where it is and added where it is missing', () => {
  expect(withPort('A=1\nexport API_PORT = 5\nB=2', 9)).toBe('A=1\nAPI_PORT=9\nB=2');
  expect(withPort('A=1\n# API_PORT=5', 9)).toBe('A=1\n# API_PORT=5\nAPI_PORT=9\n');
  expect(withPort('', 9)).toBe('API_PORT=9\n');
});
