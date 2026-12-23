import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type EnabledEventConfig,
  eventConfigSchema,
  telegramEventSchema,
} from '@stitchgram/shared';
import bigInt from 'big-integer';
import { DirectoryInboxStateSchema } from 'stitchkit/application';
import { createServer } from 'stitchkit/server';
import { Api, TelegramClient } from 'teleproto';
import { NewMessageEvent } from 'teleproto/events';
import { StringSession } from 'teleproto/sessions';
import { z } from 'zod';
import { createTelegramApplication } from '../core/application';
import { repositoryRoot } from '../core/paths';
import { createTelegramEventResources } from './resource';

const receivedSchema = z.strictObject({
  deliveryKey: z.string(),
  identity: z.strictObject({ source: z.string(), key: z.string() }),
  entry: telegramEventSchema,
});
const cleanup: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function directory() {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-events-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function configuration(dir: string, url: string): EnabledEventConfig {
  const config = eventConfigSchema.parse({
    enabled: true,
    directory: dir,
    consumerKey: 'fixture-consumer',
    wakeOn: 'private',
    until: '2099-01-01T00:00:00.000Z',
    sink: { url, idempotent: true, timeoutMs: 1000 },
    limits: {
      maxPendingEntries: 2,
      maxEntryBytes: 8192,
      maxAttempts: 3,
      retain: 8,
      leaseMs: 30_000,
      pollIntervalMs: 60_000,
      overflow: 'refuse-and-degrade',
    },
  });
  if (!config.enabled) throw new Error('enabled fixture required');
  return config;
}
function receiver(fetch: (req: Request) => Promise<Response>) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch });
  cleanup.push(() => server.stop(true));
  return server.url.href;
}
async function fixture(config: EnabledEventConfig, clock?: () => Date, account?: string) {
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  const destroy = spyOn(client, 'destroy').mockResolvedValue();
  let events: ReturnType<typeof createTelegramEventResources> | undefined;
  const runtime = createTelegramApplication({
    connect: async () => client,
    resources(client, operations, run) {
      events = createTelegramEventResources({
        client,
        operations,
        run,
        config,
        clock,
        account,
      });
      return events.resources;
    },
    listen: () => createServer({ hostname: '127.0.0.1', port: 0, services: [] }),
  });
  cleanup.push(async () => {
    await runtime.app.shutdown({ gracePeriodMs: 1000, forceTimeoutMs: 1000 });
    destroy.mockRestore();
  });
  await runtime.app.start();
  if (!events) throw new Error('intake missing');
  return { ...runtime, events, client, destroy };
}
function message(
  id: number,
  text = 'Original',
  privateChat = true,
  out = false,
  person = 123,
) {
  const message = new Api.Message({
    id,
    date: 1_700_000_000,
    message: text,
    out,
    peerId: privateChat
      ? new Api.PeerUser({ userId: bigInt(person) })
      : new Api.PeerChannel({ channelId: bigInt(456) }),
    entities: [new Api.MessageEntityBold({ offset: 0, length: 4 })],
  });
  return new NewMessageEvent(
    message,
    new Api.UpdateNewMessage({ message, pts: 1, ptsCount: 1 }),
  );
}
async function emit(client: TelegramClient, event: NewMessageEvent) {
  for (const [, handle] of client.listEventHandlers()) await handle(event);
}
async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 3000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error('fixture deadline exceeded');
    await Bun.sleep(5);
  }
}

test('one message number in two accounts is two events, and the main account keeps its keys', async () => {
  const entries: z.infer<typeof receivedSchema>[] = [];
  const url = receiver(async (req) => {
    const body = receivedSchema.parse(await req.json());
    entries.push(body);
    return Response.json({ acknowledged: true, deliveryKey: body.deliveryKey });
  });
  for (const account of [undefined, 'work']) {
    const run = await fixture(configuration(await directory(), url), undefined, account);
    await emit(run.client, message(12));
    await run.events.flush();
  }
  expect(entries.map(({ identity, entry }) => [identity.key, entry.account])).toEqual([
    ['123:12', undefined],
    ['work:123:12', 'work'],
  ]);
  expect(new Set(entries.map(({ deliveryKey }) => deliveryKey)).size).toBe(2);
});

test('managed NewMessage saves raw data before delivery, deduplicates first payload and detaches on shutdown', async () => {
  const dir = await directory();
  const entries: z.infer<typeof receivedSchema>[] = [];
  const url = receiver(async (req) => {
    const body = receivedSchema.parse(await req.json());
    expect(req.headers.get('Idempotency-Key')).toBe(body.deliveryKey);
    const files = (await readdir(dir)).filter((name) => !name.startsWith('.'));
    expect(files).toHaveLength(1);
    const file = files.at(0);
    if (!file) throw new Error('durable input absent');
    expect(await readFile(join(dir, file), 'utf8')).toContain('Original');
    entries.push(body);
    return Response.json({ acknowledged: true, deliveryKey: body.deliveryKey });
  });
  const run = await fixture(configuration(dir, url));
  await emit(run.client, message(12));
  await emit(run.client, message(12, 'Replacement'));
  await run.events.flush();
  expect(entries).toHaveLength(1);
  expect(entries.at(0)?.entry.message.entities).toMatchObject([{ offset: 0, length: 4 }]);
  await emit(run.client, message(12));
  await run.events.flush();
  expect(entries).toHaveLength(1);
  expect((await run.events.status()).state?.receipts).toHaveLength(1);
  await run.app.shutdown();
  expect(run.client.listEventHandlers()).toHaveLength(0);
  expect(run.destroy.mock.calls).toHaveLength(1);
  const next = await fixture(configuration(dir, url));
  await emit(next.client, message(12));
  await next.events.flush();
  expect(entries).toHaveLength(1);
});

test('lost acknowledgement leaves a pending claim; restart redelivers one stable key to an idempotent receiver', async () => {
  const dir = await directory();
  const effects = new Set<string>();
  const keys: string[] = [];
  let acknowledge = false;
  let now = new Date();
  const url = receiver(async (req) => {
    const body = receivedSchema.parse(await req.json());
    keys.push(body.deliveryKey);
    effects.add(body.deliveryKey);
    return Response.json(
      acknowledge
        ? { acknowledged: true, deliveryKey: body.deliveryKey }
        : { lost: true },
    );
  });
  const run = await fixture(configuration(dir, url), () => now);
  await emit(run.client, message(21));
  await run.events.flush();
  const pending = await run.events.status();
  expect(pending.state?.claims).toHaveLength(1);
  expect(pending.state?.receipts).toHaveLength(0);
  await run.app.shutdown();
  const statePath = join(dir, '.inbox-state.json');
  const crashed = DirectoryInboxStateSchema.parse(
    JSON.parse(await readFile(statePath, 'utf8')),
  );
  for (const claim of crashed.claims) {
    claim.leaseId = 'fixture-crashed-owner';
    claim.leaseUntil = new Date(now.getTime() - 1000).toISOString();
  }
  await writeFile(statePath, JSON.stringify(crashed));
  acknowledge = true;
  const next = await fixture(configuration(dir, url), () => now);
  now = new Date(now.getTime() + 60_000);
  await next.events.flush();
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  expect(effects.size).toBe(1);
  expect((await next.events.status()).state?.receipts).toHaveLength(1);
});

test('explicit capacity refuses input and degrades health; private, outgoing and deadline policy is enforced', async () => {
  const dir = await directory();
  const url = receiver(async () => Response.json({ unavailable: true }, { status: 503 }));
  const config = configuration(dir, url);
  config.limits.maxPendingEntries = 1;
  const run = await fixture(config);
  await emit(run.client, message(1, 'Ignored', false));
  await emit(run.client, message(2, 'Ignored', true, true));
  expect((await readdir(dir)).filter((f) => !f.startsWith('.'))).toHaveLength(0);
  await emit(run.client, message(3));
  await emit(run.client, message(4));
  expect((await run.events.status()).acceptFailures).toBe(1);
  expect(run.app.getSnapshot().health).toBe('degraded');
  expect((await readdir(dir)).filter((f) => !f.startsWith('.'))).toHaveLength(1);
  await run.events.flush();
  expect((await run.events.status()).state?.receipts).toHaveLength(0);
  const expiredDir = await directory();
  const expired = configuration(expiredDir, url);
  expired.until = '2000-01-01T00:00:00.000Z';
  const stopped = await fixture(expired);
  await emit(stopped.client, message(5));
  expect((await stopped.events.status()).windowOpen).toBe(false);
  expect((await readdir(expiredDir)).filter((f) => !f.startsWith('.'))).toHaveLength(0);
});

test('renewed lease prevents a second owner from delivering a slow consumer effect', async () => {
  const dir = await directory();
  let calls = 0;
  let release: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const url = receiver(async (req) => {
    const body = receivedSchema.parse(await req.json());
    calls++;
    await hold;
    return Response.json({ acknowledged: true, deliveryKey: body.deliveryKey });
  });
  // Both owners see the same time. Advance it only after observing durable state,
  // so the test exercises lease renewal even when a filesystem write is slow.
  const config = configuration(dir, url);
  config.limits.leaseMs = 100;
  const initial = Date.now();
  let now = initial;
  const clock = () => new Date(now);
  const first = await fixture(config, clock);
  const second = await fixture(config, clock);
  try {
    // Finish both activation polls before assigning the first delivery.
    await Promise.all([first.events.flush(), second.events.flush()]);
    await emit(first.client, message(8));
    const delivery = first.events.flush();
    await until(() => calls === 1);
    const claim = async () => (await second.events.status()).state?.claims.at(0);
    const original = await claim();
    const deadline = initial + config.limits.leaseMs;
    expect(original?.leaseUntil).toBe(new Date(deadline).toISOString());
    now += Math.floor(config.limits.leaseMs / 2);
    const renewed = new Date(now + config.limits.leaseMs).toISOString();
    await until(async () => (await claim())?.leaseUntil === renewed);
    now = deadline + 1;
    expect((await second.events.flush()).handled).toBe(0);
    // The first owner keeps renewing, so the lease may already end later than observed.
    const held = await claim();
    expect(held).toMatchObject({ leaseId: original?.leaseId, attempts: 1 });
    expect(Date.parse(held?.leaseUntil ?? '')).toBeGreaterThanOrEqual(
      Date.parse(renewed),
    );
    expect(calls).toBe(1);
    release?.();
    expect((await delivery).handled).toBe(1);
    expect((await first.events.status()).state?.receipts).toHaveLength(1);
  } finally {
    release?.();
  }
});

test('infrastructure directory and a receiver without explicit idempotence are refused', async () => {
  const config = configuration(await directory(), 'http://fixture.invalid/events');
  expect(() =>
    eventConfigSchema.parse({
      ...config,
      sink: { ...config.sink, idempotent: false },
    }),
  ).toThrow();
  config.directory = repositoryRoot;
  await expect(fixture(config)).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });
});

test('the chat with sign-in codes is not delivered, also when an earlier version saved it', async () => {
  const dir = await directory();
  const seen: string[] = [];
  let up = false;
  const url = receiver(async (req) => {
    const body = receivedSchema.parse(await req.json());
    if (!up) return new Response(null, { status: 503 });
    seen.push(body.entry.chatId);
    return Response.json({ acknowledged: true, deliveryKey: body.deliveryKey });
  });
  let now = new Date();
  const run = await fixture(configuration(dir, url), () => now);
  await emit(run.client, message(30, 'Login code: 24680', true, false, 777000));
  expect((await readdir(dir)).filter((name) => !name.startsWith('.'))).toEqual([]);
  await emit(run.client, message(31));
  await run.events.flush();
  await run.app.shutdown();
  const [name = ''] = (await readdir(dir)).filter((file) => !file.startsWith('.'));
  const saved = await readFile(join(dir, name), 'utf8');
  expect(saved).toContain('"chatId":"123"');
  await writeFile(join(dir, name), saved.replace('"chatId":"123"', '"chatId":"777000"'));
  up = true;
  now = new Date(now.getTime() + 60_000);
  const next = await fixture(configuration(dir, url), () => now);
  await emit(next.client, message(32));
  await next.events.flush();
  expect(seen).toEqual(['123']);
  expect((await next.events.status()).state?.receipts).toHaveLength(2);
});
