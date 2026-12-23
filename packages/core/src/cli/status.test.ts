import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { ProductBriefStatusSchema } from 'stitchkit/products';
import { accountSessions } from '../core/session';
import { stitchGramVersion } from '../core/version';
import { answeringService } from '../host/service';
import { readStatus, type StatusSource } from './status';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-status-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const manager = (running: boolean): StatusSource['manager'] => ({
  status: async () => ({ installed: true, running, startsAtBoot: true }),
});
const read = async (
  source: Omit<StatusSource, 'root' | 'sessions' | 'answering'>,
  version: string | null = null,
  running = version !== null,
) =>
  ProductBriefStatusSchema.parse(
    await readStatus({
      root,
      sessions: accountSessions(root, 'linux'),
      answering: async () => ({ running, version }),
      ...source,
    }),
  );
function signIn() {
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=fixture\n');
  writeFileSync(join(root, 'session.txt'), 'fixture');
}

test('an installation without keys or a session is not configured', async () => {
  const fresh = {
    tool: 'stitchgram',
    version: stitchGramVersion,
    configured: false,
    daemonState: 'unconfigured',
    daemonVersion: null,
    update: null,
  };
  expect(await read({ manager: manager(false) })).toMatchObject(fresh);
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=fixture\n');
  expect(await read({ manager: manager(false) })).toMatchObject(fresh);
  writeFileSync(join(root, 'session.txt'), '');
  expect(await read({ manager: manager(false) })).toMatchObject(fresh);
});

test('a signed-in installation shows its service and the version of the running process', async () => {
  signIn();
  expect(await read({ manager: manager(false) })).toMatchObject({
    configured: true,
    daemonState: 'stopped',
  });
  expect(await read({ manager: manager(true) }, '0.1.0')).toMatchObject({
    daemonState: 'running',
    daemonVersion: '0.1.0',
  });
  // Without launchd or systemd only the answer of the service shows that it runs.
  expect(await read({ manager: null })).toMatchObject({ daemonState: 'stopped' });
  expect(await read({ manager: null }, '0.1.0')).toMatchObject({
    daemonState: 'running',
  });
});

test('a service of another installation is named, and any other failure stays a failure', async () => {
  const refuse = (error: Error): StatusSource['manager'] => ({
    status: () => Promise.reject(error),
  });
  const other = new AppError('SERVICE_FROM_ANOTHER_INSTALLATION', {
    message: 'fixture',
    status: 409,
  });
  expect(await read({ manager: refuse(other) }, '0.1.0')).toMatchObject({
    configured: true,
    daemonState: 'running',
    ownInstallation: false,
  });
  // Its key can be in a place that this installation does not know. The service still runs.
  expect(await read({ manager: refuse(other) }, null, true)).toMatchObject({
    daemonState: 'running',
    daemonVersion: null,
  });
  expect(await read({ manager: refuse(other) })).toMatchObject({
    daemonState: 'stopped',
  });
  expect(read({ manager: refuse(new Error('fixture')) })).rejects.toThrow('fixture');
});

test('only a StitchGram service counts as an answer', async () => {
  let reply = Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => reply });
  const port = server.port ?? 0;
  try {
    expect(await answeringService(port)).toEqual({ running: true, version: null });
    reply = Response.json({ ok: true, version: '0.1.0' });
    expect(await answeringService(port)).toEqual({ running: true, version: '0.1.0' });
    reply = Response.json({ status: 'ready' });
    expect(await answeringService(port)).toEqual({ running: false, version: null });
    reply = new Response('another program');
    expect(await answeringService(port)).toEqual({ running: false, version: null });
  } finally {
    await server.stop(true);
  }
  expect(await answeringService(port)).toEqual({ running: false, version: null });
});
