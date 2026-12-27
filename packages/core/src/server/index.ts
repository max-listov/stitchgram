import './private-output';
import { join } from 'node:path';
import { type BunServerHandle, createServer, type ServiceDef } from 'stitchkit/server';
import { askMacosWindow, createMacosOwnerAsks } from 'stitchkit/service-host/macos';
import { ChatKeyStore } from '../access/key-store';
import { heardDecision } from '../access/keys';
import { ownerAsksService } from '../access/owner-asks';
import { backgroundAccount } from '../accounts/background';
import { accountClaims } from '../accounts/claims';
import { readAccounts } from '../accounts/config';
import { accountRouter } from '../accounts/router';
import { followDecisions } from '../activity/decisions';
import { activityJournal, observeConnection } from '../activity/journal';
import type { ActivitySource } from '../activity/service';
import { ActivityStore } from '../activity/store';
import { createTelegramApplication } from '../core/application';
import { config } from '../core/config';
import { createLogger } from '../core/logger';
import { commandPrefix, foldersOf, stateRoot } from '../core/paths';
import { safeCause } from '../core/safe-cause';
import { accountSessions, sessionRejection } from '../core/session';
import { requireUnused } from '../host/port';
import { APP } from '../macos/app/identity';
import { installedApp, place } from '../macos/app/install';
import { ownTeam } from '../macos/team';
import { openOnMac } from '../programs/chat-link';
import { outsideDecision } from '../programs/decide';
import { openProgramSocket } from '../programs/socket';
import { agentSteps } from '../programs/steps';
import { programSocket } from '../programs/stitchmux';
import { createTelegramClient } from '../telegram/client';
import { observeTelegramConnection } from '../telegram/connection';
import { TestStore } from '../testing/store';
import { appWindow } from '../window/window';
import { telegramAccount } from './account';
import { managedOperatorKey } from './operator-key';
import { telegramSurface } from './surface';

const log = createLogger('stitchgram:server');
if (
  !config.apiAuthToken &&
  config.apiHost !== '127.0.0.1' &&
  config.apiHost !== 'localhost'
) {
  throw new Error('API_AUTH_TOKEN is required when API_HOST is not localhost.');
}

// One service owns the session, so a second one ends before it opens the databases or connects to Telegram.
requireUnused(config.apiPort, config.apiHost);

const stateDirectory = foldersOf().data;
const testStore = new TestStore(join(stateDirectory, 'testing.sqlite'));
const store = new ActivityStore(join(stateDirectory, 'activity.sqlite'));
const keyStore = new ChatKeyStore(join(stateDirectory, 'access.sqlite'));
followDecisions(store, keyStore);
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
  call(operation, ctx, accountId) {
    if (!accountCalls) throw new Error('The account service is not ready');
    const method = accountCalls.methods[operation];
    if (!method) throw new Error(`Unknown account operation: ${operation}`);
    if (accountId && ctx.principal && typeof ctx.principal === 'object') {
      const targetAccount = accounts.find(({ id }) => id === accountId);
      if (!targetAccount) {
        return Promise.reject(
          new Error(`The account ${accountId} of this approval is not connected`),
        );
      }
      return Promise.resolve(method.handler({ ...ctx, accounts: [targetAccount.name] }));
    }
    return Promise.resolve(method.handler(ctx));
  },
};
/** The account operations with their router and journal. Set when the listener starts. */
let accountCalls: ServiceDef | undefined;
/** `keys.decide` with its journal, for a decision that comes from another program. */
let decideCall: ServiceDef['methods'][string] | undefined;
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

const owner = createMacosOwnerAsks({
  app: place(installedApp()),
  teamIdentifier: ownTeam,
  installHint: `Install it: ${commandPrefix} app install`,
});
const window = appWindow({ store, approvals: () => keyStore.approvals() });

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
    const keysService = router.route('keys', services.keys);
    decideCall = recorder.record(keysService).methods.decide;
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
          keys: keysService,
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
        window,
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

/** A program such as StitchMux waits ten seconds for an answer. */
const APP_START_MS = 8_000;
/** A person has clicked, so the app gets the keyboard at once. Then its window goes to the request. */
async function openRequest(id: string) {
  if (!(await openOnMac('-b', APP.bundleId))) return false;
  return reachesApp(() => window.showRequest(id));
}
/** Asks the app of this Mac, and starts one that is closed without its window. */
async function reachesApp(ask: () => Promise<unknown>) {
  try {
    await askMacosWindow({ ask, app: place(installedApp()), startMs: APP_START_MS });
    return true;
  } catch (error) {
    log.warn('the app did not answer', { cause: safeCause(error) });
    return false;
  }
}
const steps = agentSteps({
  store,
  owner,
  approvals: () => keyStore.approvals(),
  accountOf: (one) => {
    const accountId = one.account ?? keyStore.get(one.key.id).account;
    return accounts.find(({ id }) => id === accountId)?.name ?? null;
  },
  chat: (name, target) =>
    accounts.find((account) => account.name === name)?.activity?.chat(target) ?? null,
  desktop:
    process.platform === 'darwin'
      ? {
          openLink: (url) => openOnMac(url),
          openRequest,
          decide: outsideDecision({
            owner,
            store: keyStore,
            async decide(input, by) {
              if (!decideCall) throw new Error('The keys service is not ready');
              await decideCall.handler(heardDecision(input, by));
            },
          }),
        }
      : null,
});
let programs: Awaited<ReturnType<typeof openProgramSocket>> | undefined;
/** Telegram works without it, so a failure here is only logged. */
async function answerPrograms() {
  try {
    programs = await openProgramSocket(programSocket(), [
      ...steps.services,
      ...(process.platform === 'darwin' ? [ownerAsksService(owner)] : []),
    ]);
  } catch (error) {
    log.error('programs of this user get no steps', { cause: safeCause(error) });
  }
}

/** The content of an undecided write must not outlive its hour, also when nobody asks. */
const sweep = setInterval(() => keyStore.sweep(), 60_000);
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
  clearInterval(forget);
  steps.close();
  owner.close();
  void Promise.all([
    app.shutdown(),
    ...extras.map(({ background }) => background.stop()),
    programs?.close(),
  ])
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
  await answerPrograms();
  log.info('server started', {
    host: config.apiHost,
    port: config.apiPort,
    accounts: accounts.length,
    durationMs: Date.now() - started,
  });
}
await start();
