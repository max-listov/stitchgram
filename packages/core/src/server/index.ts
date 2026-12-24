import { homedir } from 'node:os';
import { join } from 'node:path';
import { type BunServerHandle, createServer, type ServiceDef } from 'stitchkit/server';
import { ChatKeyStore } from '../access/key-store';
import { backgroundAccount } from '../accounts/background';
import { accountClaims } from '../accounts/claims';
import { readAccounts } from '../accounts/config';
import { accountRouter } from '../accounts/router';
import { activityJournal, observeConnection } from '../activity/journal';
import type { ActivitySource } from '../activity/service';
import { ActivityStore } from '../activity/store';
import { createTelegramApplication } from '../core/application';
import { config } from '../core/config';
import { createLogger } from '../core/logger';
import { stateRoot } from '../core/paths';
import { safeCause } from '../core/safe-cause';
import { accountSessions, sessionRejection } from '../core/session';
import { createTelegramClient } from '../telegram/client';
import { observeTelegramConnection } from '../telegram/connection';
import { TestStore } from '../testing/store';
import { telegramAccount } from './account';
import { managedOperatorKey } from './operator-key';
import { keepLogPrivate } from './private-output';
import { telegramSurface } from './surface';

const log = createLogger('stitchgram:server');
if (
  !config.apiAuthToken &&
  config.apiHost !== '127.0.0.1' &&
  config.apiHost !== 'localhost'
) {
  throw new Error('API_AUTH_TOKEN is required when API_HOST is not localhost.');
}

const stateDirectory = join(homedir(), '.local/share/stitchgram');
const testStore = new TestStore(join(stateDirectory, 'testing.sqlite'));
const store = new ActivityStore(join(stateDirectory, 'activity.sqlite'));
const keyStore = new ChatKeyStore(join(stateDirectory, 'access.sqlite'));
const operatorKey = managedOperatorKey(config.apiAuthToken, config.apiPort);
const [mainFiles, ...extraFiles] = readAccounts(stateRoot);

const journal: Pick<ActivitySource, 'store' | 'accounts'> = {
  store,
  accounts: () => [
    {
      account: main.name,
      state: 'ready',
      problem: null,
      profile: main.profile,
      connection: main.connection(),
    },
    ...extras.map(({ account, background }) => ({
      account: account.name,
      state: background.state(),
      problem: background.problem(),
      profile: account.profile,
      connection: account.connection(),
    })),
  ],
};
const claim = accountClaims();
const onFailure = (account: string) => (error: unknown) =>
  log.error('application resource failed', { account, cause: safeCause(error) });

const keys: Parameters<typeof telegramAccount>[0]['keys'] = {
  store: keyStore,
  call(operation, ctx) {
    if (!accountCalls) throw new Error('The account service is not ready');
    const method = accountCalls.methods[operation];
    if (!method) throw new Error(`Unknown account operation: ${operation}`);
    return Promise.resolve(method.handler(ctx));
  },
};
/** The account operations with their router and journal. Set when the listener starts. */
let accountCalls: ServiceDef | undefined;
const sessions = accountSessions(stateRoot);
const createClient = (options: { account: string; signal?: AbortSignal }) =>
  createTelegramClient({
    ...options,
    session: sessions(options.account),
    apiId: config.apiId,
    apiHash: config.apiHash,
  });
const main = telegramAccount({
  files: mainFiles,
  main: true,
  testStore,
  claim,
  journal,
  keys,
  createClient,
});
const extras = extraFiles.map((files) => {
  const account = telegramAccount({
    files,
    main: false,
    testStore,
    claim,
    journal,
    keys,
    createClient,
  });
  return {
    account,
    background: backgroundAccount({
      name: account.name,
      async create(signal) {
        const { app, run, wait } = createTelegramApplication({
          resources: await account.eventResources(),
          async connect() {
            const client = await account.connect(signal);
            account.open(client, run, wait);
            await sessions(account.name).forgetEarlier();
            return client;
          },
          onFailure: onFailure(account.name),
        });
        return app;
      },
    }),
  };
});
const accounts = [main, ...extras.map(({ account }) => account)];
const router = accountRouter(accounts, {
  bot: (id) => testStore.get(id).account,
  chats: (id) => keyStore.get(id).account,
});
const recorder = activityJournal({
  store,
  account: router.find,
  grant: (id) => testStore.get(id),
  chatKey: (id) => keyStore.get(id),
});

/** Ends a connection attempt that hangs, so a stop does not wait for Telegram. */
const starting = new AbortController();
const { app, admission } = createTelegramApplication({
  resources: await main.eventResources(),
  connect: () => main.connect(starting.signal),
  onFailure: onFailure(main.name),
  listen(client, run, wait): BunServerHandle {
    const services = main.open(client, run, wait);
    const { activity } = main;
    if (!activity) throw new Error('The main account has no journal');
    const accountService = router.route('account', services.account);
    accountCalls = recorder.record(accountService);
    const surface = telegramSurface(
      accountService,
      operatorKey,
      (operator) => ({
        application: app.getSnapshot(),
        admission: admission.getSnapshot(),
        telegram: observeTelegramConnection(client),
        ...(operator
          ? {
              accounts: journal
                .accounts()
                .map(({ account, state }) => ({ account, state })),
            }
          : {}),
      }),
      {
        testAdmin: router.route('testAdmin', services.testAdmin),
        test: router.route('test', services.test),
        chats: {
          keys: router.route('keys', services.keys),
          key: router.route('key', services.key),
          writes: (id) => keyStore.get(id).writing !== 'deny',
        },
        resolve: {
          bot: (token) => testStore.resolve(token),
          chats: (token) => keyStore.resolve(token),
        },
      },
      {
        journal: recorder,
        store,
        source: { ...activity, service: router.route('activity', services.activity) },
        recipients: router.route('recipients', services.recipients),
      },
    );
    const server = createServer({
      hostname: config.apiHost,
      port: config.apiPort,
      ...surface.config,
      wrapFetch: observeConnection,
    });
    return {
      url: server.url,
      port: server.port,
      runtime: server.runtime,
      get status() {
        return server.status;
      },
      async shutdown(options) {
        surface.disconnect();
        try {
          return await server.shutdown(options);
        } finally {
          await surface.close();
        }
      },
    };
  },
});

/** The content of an undecided write must not outlive its hour, also when nobody asks. */
const sweep = setInterval(() => keyStore.sweep(), 60_000);
const trim = setInterval(keepLogPrivate, 60_000);
trim.unref();
const forget = setInterval(() => testStore.prune(), 24 * 60 * 60_000);
forget.unref();
const end = Promise.withResolvers<void>();
/** Settles after the last connection is closed. A failed shutdown sets the exit code. */
export const stopped = end.promise;
let stopping = false;
const stop = () => {
  stopping = true;
  starting.abort(new Error('The service is stopping'));
  clearInterval(sweep);
  clearInterval(trim);
  clearInterval(forget);
  void Promise.all([app.shutdown(), ...extras.map(({ background }) => background.stop())])
    .then(([result]) => {
      const { outcome, cleanupComplete, pendingOperations, durationMs } = result;
      log.info('application stopped', {
        outcome,
        cleanupComplete,
        pendingOperations,
        durationMs,
      });
      if (result.outcome !== 'clean' || !result.cleanupComplete) process.exitCode = 1;
    })
    .catch((error: unknown) => {
      log.error('shutdown failed', { cause: safeCause(error) });
      process.exitCode = 1;
    })
    .finally(end.resolve);
};
/** Bun would print the whole error, and its text can hold a chat or a message. */
const crash = (error: unknown) => {
  log.error('service ended by an unexpected error', { cause: safeCause(error) });
  process.exit(1);
};
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

const LOCKED_PAUSE_MS = 60_000;
async function start() {
  const started = Date.now();
  try {
    await app.start();
    await sessions(main.name).forgetEarlier();
  } catch (error) {
    // A stop during the start ends it. That stop then closes everything itself.
    if (stopping) return;
    const rejected = sessionRejection(error);
    log.error('service did not start', {
      account: main.name,
      durationMs: Date.now() - started,
      cause: safeCause(error),
      reason: rejected?.message,
    });
    // launchd starts the service again at once, and macOS could then ask for the keychain every few seconds.
    if (rejected?.code === 'SESSION_LOCKED')
      await Promise.race([Bun.sleep(LOCKED_PAUSE_MS), stopped]);
    process.exit(1);
  }
  for (const { background } of extras) background.start();
  log.info('server started', {
    host: config.apiHost,
    port: config.apiPort,
    accounts: accounts.length,
    durationMs: Date.now() - started,
  });
}
await start();
