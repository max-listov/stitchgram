import { expect, spyOn, test } from 'bun:test';
import { createServer, type Socket } from 'node:net';
import { testResult } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { createHandler } from 'stitchkit/server';
import { Api, TelegramClient } from 'teleproto';
import { AuthKey } from 'teleproto/crypto/AuthKey';
import type { Entity, EntityLike } from 'teleproto/define';
import { Logger, LogLevel } from 'teleproto/extensions/Logger';
import { ConnectionTCPFull, MTProtoSender, NetSocket } from 'teleproto/network';
import { StringSession } from 'teleproto/sessions';
import { telegramSurface } from '../server/surface';
import { telegramService } from '../service/telegram';
import { testingServices } from '../testing/service';
import { TestStore } from '../testing/store';
import { testingTelegram } from '../testing/telegram';
import {
  observeTelegramConnection,
  requireTelegramConnection,
  TelegramUnavailableError,
  telegramConnectionOptions,
} from './connection';

async function until(predicate: () => boolean, message: string, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await Bun.sleep(10);
  }
}

/** Real TCPFull transport and native reconnect loop; RPC replies are fixture data. */
async function fixture(retries = telegramConnectionOptions.connectionRetries) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  async function listen(port: number) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  }
  async function offline() {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    for (const socket of sockets) socket.destroy();
    await closed;
  }
  await listen(0);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TCP address missing');
  const port = address.port;
  let refused = 0;
  class OutageConnection extends ConnectionTCPFull {
    override async connect() {
      try {
        await super.connect();
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED')
          refused++;
        throw error;
      }
    }
  }
  const client = new TelegramClient(
    new StringSession(''),
    1,
    'fixture',
    telegramConnectionOptions,
  );
  client.setLogLevel(LogLevel.NONE);
  const key = new AuthKey();
  await key.setKey(Buffer.alloc(256, 1));
  const logger = new Logger(LogLevel.NONE);
  const sender = new MTProtoSender(key, {
    logger,
    client,
    dcId: 1,
    retries,
    isMainSender: false,
    securityChecks: true,
    reconnectRetries: retries,
    autoReconnect: telegramConnectionOptions.autoReconnect,
    connectTimeout: 1,
    lifecycleCallback: (event) => client._handleConnectionLifecycle(event),
  });
  client._sender = sender;
  client._connectedDeferred.resolve();
  await sender.connect(
    new OutageConnection({
      ip: '127.0.0.1',
      port,
      dcId: 1,
      loggers: logger,
      socket: NetSocket,
    }),
    false,
  );
  const bot = new Api.User({
    id: bigInt(123),
    accessHash: bigInt(1),
    bot: true,
    firstName: 'Fixture',
  });
  const message = new Api.Message({
    id: 12,
    date: 1700000000,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: 'fixture history',
  });
  spyOn(client, 'getMe').mockResolvedValue(new Api.User({ id: bigInt(42), self: true }));
  function entity(input: EntityLike): Promise<Entity>;
  function entity(input: EntityLike[]): Promise<Entity[]>;
  async function entity(input: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
    return Array.isArray(input) ? input.map(() => bot) : bot;
  }
  client.getEntity = entity;
  let requests = 0;
  spyOn(sender, 'addStateToQueue').mockImplementation((state) => {
    requests++;
    if (!(state.request instanceof Api.messages.GetHistory))
      throw new Error('unexpected fixture RPC');
    state.resolve(
      new Api.messages.Messages({
        messages: [message],
        topics: [],
        users: [bot],
        chats: [],
      }),
    );
  });
  return {
    client,
    sender,
    bot,
    offline,
    restore: () => listen(port),
    get refused() {
      return refused;
    },
    get requests() {
      return requests;
    },
    async close() {
      await client.destroy();
      if (server.listening) await offline();
    },
  };
}

function grant(store: TestStore) {
  return store.issue(
    {
      peer: '123',
      subject: 'fixture',
      project: 'acme/shop',
      task: 'reconnect',
      durationMinutes: 30,
      maxReads: 20,
      maxWrites: 10,
      allowWrites: true,
      allowMedia: false,
      effectsAcknowledged: true,
    },
    '42',
    'fixture',
    0,
  );
}

test('native TCP outage exceeds five refused dials; same client resumes scoped history without replaying refused writes', async () => {
  const f = await fixture();
  const store = new TestStore(':memory:');
  const { token } = grant(store);
  const run = testingTelegram(f.client, store);
  const surface = telegramSurface(
    telegramService(f.client, (work) => work(new AbortController().signal)),
    'fixture-owner',
    () => ({ telegram: observeTelegramConnection(f.client) }),
    {
      ...testingServices(f.client, store),
      resolve: { bot: (token) => store.resolve(token) },
    },
  );
  const handler = createHandler(surface.config);
  async function status(credential = token) {
    return handler(
      new Request('http://localhost/test/status', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${credential}`,
        },
        body: '{}',
      }),
    );
  }
  async function action(input: Parameters<typeof run.run>[1]) {
    const response = await handler(
      new Request('http://localhost/test/run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(input),
      }),
    );
    expect(response.status).toBe(200);
    return testResult.parse(await response.json());
  }
  try {
    expect((await (await status()).json()).connection.state).toBe('connected');
    const before = await action({
      actionKey: 'before-outage',
      action: { operation: 'history', limit: 1 },
    });
    expect(before.messages?.at(0)?.text).toBe('fixture history');
    await f.offline();
    await until(() => f.refused >= 6, 'six real refused dials were not observed', 45_000);
    expect(observeTelegramConnection(f.client)).toMatchObject({
      state: 'reconnecting',
      connected: false,
    });
    expect(() => requireTelegramConnection(f.client)).toThrow(TelegramUnavailableError);
    expect((await (await status()).json()).connection).toMatchObject({
      state: 'reconnecting',
      connected: false,
    });
    expect((await status('invalid')).status).toBe(401);
    const write = {
      actionKey: 'offline-send',
      action: { operation: 'send', text: 'never send this' },
    } satisfies Parameters<typeof run.run>[1];
    expect(await action(write)).toMatchObject({
      outcome: 'refused',
      code: 'TELEGRAM_UNAVAILABLE',
    });
    expect(f.requests).toBe(1);
    const ownerWrite = await handler(
      new Request('http://localhost/sendMessage', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer fixture-owner',
        },
        body: JSON.stringify({ channel: 'me', message: 'never send this' }),
      }),
    );
    expect(ownerWrite.status).toBe(503);
    expect(await ownerWrite.text()).toContain('TELEGRAM_UNAVAILABLE');
    expect(f.requests).toBe(1);
    const offlineRead = await action({
      actionKey: 'offline-read',
      action: { operation: 'history', limit: 1 },
    });
    expect(offlineRead).toMatchObject({
      outcome: 'refused',
      code: 'TELEGRAM_UNAVAILABLE',
    });
    await f.restore();
    await until(
      () => f.client.connected === true,
      'native sender did not reconnect',
      30_000,
    );
    expect((await (await status()).json()).connection).toMatchObject({
      state: 'connected',
      connected: true,
    });
    expect(
      (
        await action({
          actionKey: 'after-outage',
          action: { operation: 'history', limit: 1 },
        })
      ).messages?.at(0)?.id,
    ).toBe(12);
    expect(await action(write)).toMatchObject({
      outcome: 'refused',
      code: 'TELEGRAM_UNAVAILABLE',
    });
    expect(f.requests).toBe(2);
  } finally {
    await surface.close();
    await f.close();
    store.close();
  }
}, 60_000);

test('negative control: the five-attempt policy leaves the native sender dead even after TCP returns', async () => {
  const f = await fixture(5);
  try {
    await f.offline();
    await until(
      () => f.sender.lifecycle === 'dead',
      'finite retries did not exhaust',
      30_000,
    );
    expect(f.refused).toBe(5);
    await f.restore();
    await Bun.sleep(100);
    expect(observeTelegramConnection(f.client)).toMatchObject({
      state: 'dead',
      connected: false,
    });
    await expect(f.client.invoke(new Api.Ping({ pingId: bigInt(1) }))).rejects.toThrow(
      'Cannot send requests while disconnected',
    );
  } finally {
    await f.close();
  }
}, 40_000);

test('native SDK pre-queue disconnect remains a refusal if it races the connection preflight', async () => {
  const f = await fixture();
  const store = new TestStore(':memory:');
  const { grant: g } = grant(store);
  const invoke = f.client.invoke.bind(f.client);
  const raced = spyOn(f.client, 'invoke').mockImplementation(
    async (request, dc, options) => {
      await f.sender.disconnect();
      return invoke(request, dc, options);
    },
  );
  try {
    const result = await testingTelegram(f.client, store).run(g.id, {
      actionKey: 'sdk-admission-race',
      action: { operation: 'send', text: 'never queued' },
    });
    expect(result).toMatchObject({
      outcome: 'refused',
      code: 'TELEGRAM_UNAVAILABLE',
    });
    expect(raced).toHaveBeenCalledTimes(1);
    expect(f.requests).toBe(0);
  } finally {
    await f.close();
    store.close();
  }
});

test('destroy during recovery stops the sender and prevents revival after the network returns', async () => {
  const f = await fixture();
  try {
    await f.offline();
    await until(() => f.refused >= 4, 'native recovery did not start', 20_000);
    await f.client.destroy();
    await f.restore();
    await Bun.sleep(1200);
    expect(observeTelegramConnection(f.client)).toMatchObject({
      state: 'dead',
      connected: false,
    });
    expect(f.requests).toBe(0);
  } finally {
    await f.close();
  }
}, 30_000);
