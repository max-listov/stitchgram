import { expect, test } from 'bun:test';
import { createServer, type ManagedServerHandle } from 'stitchkit/server';
import { createTelegramApplication } from './application';

test('readiness and bounded work drain before the Telegram client closes', async () => {
  const events: string[] = [];
  let execute:
    | (<R>(work: (signal: AbortSignal) => Promise<R>, signal?: AbortSignal) => Promise<R>)
    | undefined;
  const client = {
    async destroy() {
      events.push('destroy');
    },
  };
  const { app, admission } = createTelegramApplication({
    async connect() {
      events.push('connect');
      return client;
    },
    listen(connected, run) {
      expect(connected).toBe(client);
      events.push('listen');
      execute = run;
      return listener(() => {
        events.push('close-http');
      });
    },
  });
  expect(admission.acquire().outcome).toBe('refused');
  await app.start();
  if (!execute) throw new Error('listener missing');
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const active = Array.from({ length: 4 }, () =>
    execute?.(async () => {
      await held;
      events.push('done');
      return 1;
    }),
  );
  await expect(execute(async () => 5)).rejects.toThrow('global-concurrency');
  expect(admission.getSnapshot().active).toBe(4);
  const stopped = app.shutdown();
  await Promise.resolve();
  expect(events).not.toContain('destroy');
  release?.();
  await Promise.all(active);
  const result = await stopped;
  expect(result.outcome).toBe('clean');
  expect(result.cleanupComplete).toBe(true);
  expect(result.pendingOperations).toBe(0);
  expect(events.indexOf('destroy')).toBeGreaterThan(events.lastIndexOf('done'));
  expect(events.filter((entry) => entry === 'destroy')).toHaveLength(1);
  await expect(execute(async () => 5)).rejects.toThrow();
});

test('a long wait takes no slot of the operations and does not delay a stop', async () => {
  let started:
    | Parameters<NonNullable<Parameters<typeof createTelegramApplication>[0]['listen']>>
    | undefined;
  const { app, admission } = createTelegramApplication({
    connect: async () => ({ async destroy() {} }),
    listen(...given) {
      started = given;
      return listener(() => {});
    },
  });
  await app.start();
  if (!started) throw new Error('listener missing');
  const [, run, wait] = started;
  const waiting = wait(
    (signal) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
  );
  expect(admission.getSnapshot().active).toBe(0);
  expect(await run(async () => 1)).toBe(1);
  const ended = waiting.then(
    () => null,
    (error: unknown) => error,
  );
  const before = Date.now();
  expect((await app.shutdown()).outcome).toBe('clean');
  expect(await ended).toMatchObject({ code: 'APPLICATION_NOT_ACCEPTING' });
  expect(Date.now() - before).toBeLessThan(2_000);
});

test('listener startup failure rolls back the connected client', async () => {
  let closed = 0;
  const { app } = createTelegramApplication({
    async connect() {
      return {
        async destroy() {
          closed++;
        },
      };
    },
    listen() {
      throw new Error('BIND_FAILED');
    },
  });
  await expect(app.start()).rejects.toThrow('BIND_FAILED');
  expect(closed).toBe(1);
});

test('a failed connection never starts a listener', async () => {
  let listening = false;
  const { app } = createTelegramApplication({
    async connect(): Promise<{ destroy(): Promise<void> }> {
      throw new Error('CONNECT_FAILED');
    },
    listen() {
      listening = true;
      return listener(() => {});
    },
  });
  await expect(app.start()).rejects.toThrow('CONNECT_FAILED');
  expect(listening).toBe(false);
});

test('forced shutdown aborts cooperative work instead of reporting an early released permit', async () => {
  let execute: (<R>(work: (signal: AbortSignal) => Promise<R>) => Promise<R>) | undefined;
  let closed = 0;
  const { app, admission } = createTelegramApplication({
    async connect() {
      return {
        async destroy() {
          closed++;
        },
      };
    },
    listen(_client, run) {
      execute = run;
      return listener(() => {});
    },
  });
  await app.start();
  if (!execute) throw new Error('listener missing');
  const active = execute(async (signal) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    signal.throwIfAborted();
  });
  const failure = active.catch((error: unknown) => error);
  expect(admission.getSnapshot().active).toBe(1);
  const result = await app.shutdown({ gracePeriodMs: 5, forceTimeoutMs: 100 });
  expect(result.outcome).toBe('forced');
  expect(await failure).toBeInstanceOf(Error);
  expect(admission.getSnapshot().active).toBe(0);
  expect(closed).toBe(1);
});

test('caller abort ends waiting but retains the permit until noncooperative work really finishes', async () => {
  let execute:
    | (<R>(work: (signal: AbortSignal) => Promise<R>, signal?: AbortSignal) => Promise<R>)
    | undefined;
  const { app, admission } = createTelegramApplication({
    connect: async () => ({ async destroy() {} }),
    listen(_client, run) {
      execute = run;
      return listener(() => {});
    },
  });
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await app.start();
    if (!execute) throw new Error('listener missing');
    const controller = new AbortController();
    const started = execute(async () => {
      await held;
      return 1;
    }, controller.signal);
    const failed = started.catch((error: unknown) => error);
    controller.abort();
    expect(await failed).toBeInstanceOf(Error);
    expect(admission.getSnapshot().active).toBe(1);
    expect(app.getSnapshot().admission.pending).toBe(1);
    release?.();
    for (let attempt = 0; admission.getSnapshot().active && attempt < 100; attempt++)
      await Bun.sleep(1);
    expect(admission.getSnapshot().active).toBe(0);
    expect(app.getSnapshot().admission.pending).toBe(0);
  } finally {
    release?.();
    await app.shutdown();
  }
});

test('a managed client restart creates fresh admission and disposes each client once', async () => {
  let generation = 0;
  const destroyed: number[] = [];
  const servers: ManagedServerHandle<unknown>[] = [];
  const { app, admission } = createTelegramApplication({
    async connect() {
      const id = ++generation;
      return {
        id,
        async destroy() {
          destroyed.push(id);
        },
      };
    },
    listen(client, run) {
      const server = createServer({
        hostname: '127.0.0.1',
        port: 0,
        services: [],
        rawRoutes: [
          {
            method: 'GET',
            path: '/',
            handler: () =>
              run(async (signal) => {
                signal.throwIfAborted();
                return Response.json(client.id);
              }),
          },
        ],
      });
      servers.push(server);
      return server;
    },
  });
  async function readGeneration() {
    const server = servers.at(-1);
    if (!server) throw new Error('listener missing');
    const response = await fetch(server.url, {
      signal: AbortSignal.timeout(1000),
    });
    expect(response.status).toBe(200);
    return response.json();
  }
  let stopped: Awaited<ReturnType<typeof app.shutdown>>;
  try {
    await app.start();
    expect(await readGeneration()).toBe(1);
    const result = await app.restart({ resourceId: 'teleproto' });
    expect(result.outcome).toBe('restarted');
    expect(generation).toBe(2);
    expect(destroyed).toEqual([1]);
    expect(servers).toHaveLength(2);
    expect(servers[0]?.status.state).toBe('clean');
    expect(await readGeneration()).toBe(2);
    expect(admission.getSnapshot().active).toBe(0);
  } finally {
    stopped = await app.shutdown();
  }
  expect(stopped.outcome).toBe('clean');
  expect(stopped.cleanupComplete).toBe(true);
  expect(servers[1]?.status.state).toBe('clean');
  expect(destroyed).toEqual([1, 2]);
});

function listener(close: () => void): ManagedServerHandle<unknown> {
  const status = {
    state: 'running' as const,
    acceptedRequests: 0,
    completedRequests: 0,
    pendingRequests: 0,
    pendingWebSockets: 0,
  };
  return {
    url: 'http://test.invalid',
    port: 0,
    runtime: undefined,
    status,
    async shutdown() {
      close();
      return {
        ...status,
        outcome: 'clean',
        pendingRequestsAtForce: 0,
        pendingWebSocketsAtForce: 0,
        abortedRequests: 0,
        forcedWebSockets: 0,
        durationMs: 0,
      };
    },
  };
}
