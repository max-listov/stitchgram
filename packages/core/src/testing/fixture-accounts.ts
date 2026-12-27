/** Two offline accounts behind the real router, keys, journal, HTTP and MCP. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bigInt from 'big-integer';
import type { RuntimeContext } from 'stitchkit/contract';
import { createHandler, type ServiceDef } from 'stitchkit/server';
import { Api } from 'teleproto';
import { ChatKeyStore } from '../access/key-store';
import { accountClaims } from '../accounts/claims';
import { readAccounts } from '../accounts/config';
import { accountRouter } from '../accounts/router';
import { followDecisions } from '../activity/decisions';
import { activityJournal } from '../activity/journal';
import { ActivityStore } from '../activity/store';
import { telegramAccount } from '../server/account';
import { telegramSurface } from '../server/surface';
import { appWindow } from '../window/window';
import { offlineClient } from './fixture-client';
import { TestStore } from './store';

const SECRET = 'fixture-owner';
const run = <R>(work: (signal: AbortSignal) => Promise<R>, signal?: AbortSignal) =>
  work(signal ?? new AbortController().signal);
const allow = (id: number) =>
  JSON.stringify({ replyGuard: true, replyAllowlist: [{ id, note: '' }] });

/** `work` can be left without a connection. Each account has its own recipient file. */
export async function twoAccounts({
  connectWork = true,
  workUser = 43,
  answer,
}: {
  connectWork?: boolean;
  workUser?: number;
  answer?: Parameters<typeof offlineClient>[0];
} = {}) {
  const cleanups: (() => unknown)[] = [];
  /** The clock of the keys. */
  const time = { now: Date.now() };
  const root = mkdtempSync(join(tmpdir(), 'stitchgram-two-'));
  cleanups.push(() => rmSync(root, { recursive: true }));
  writeFileSync(
    join(root, 'accounts.json'),
    JSON.stringify({ accounts: [{ name: 'work' }] }),
  );
  writeFileSync(join(root, 'watch.json'), allow(501));
  writeFileSync(join(root, 'watch.work.json'), allow(502));
  const store = new ActivityStore(':memory:');
  const testStore = new TestStore(':memory:');
  const keyStore = new ChatKeyStore(':memory:', () => time.now);
  followDecisions(store, keyStore);
  let calls: ServiceDef | undefined;
  let allAccounts: Array<{ name: string; id: string | null }> = [];
  const claim = accountClaims();
  const clients = {
    main: offlineClient(answer),
    work: offlineClient(
      answer,
      new Api.User({
        id: bigInt(workUser),
        accessHash: bigInt(1),
        self: true,
        firstName: 'Work',
      }),
    ),
  };
  const [mainFiles, workFiles] = readAccounts(root);
  if (!workFiles) throw new Error('second account missing');
  const account = (files: typeof mainFiles, main: boolean) =>
    telegramAccount({
      files,
      main,
      testStore,
      claim,
      journal: { store, accounts: () => [] },
      keys: {
        store: keyStore,
        call: async (operation, ctx, accountId) => {
          if (accountId && ctx.principal && typeof ctx.principal === 'object') {
            const target = allAccounts.find(({ id }) => id === accountId);
            if (!target)
              throw new Error(
                `The account ${accountId} of this approval is not connected`,
              );
            return calls?.methods[operation]?.handler({
              ...ctx,
              accounts: [target.name],
            });
          }
          return calls?.methods[operation]?.handler(ctx);
        },
        trusted: async (request) => request?.headers.get('x-fixture-app') === 'yes',
      },
      createClient: async () => (main ? clients.main : clients.work).client,
    });
  const main = account(mainFiles, true);
  const work = account(workFiles, false);
  allAccounts = [main, work];
  const services = main.open(await main.connect(), run, run);
  if (connectWork) work.open(await work.connect(), run, run);
  const router = accountRouter([main, work], {
    bot: (id) => testStore.get(id).account,
    chats: (id) => keyStore.get(id).account,
  });
  const { activity } = main;
  if (!activity) throw new Error('journal missing');
  const journal = activityJournal({
    store,
    account: router.find,
    grant: (id) => testStore.get(id),
    chatKey: (id) => keyStore.get(id),
  });
  const accountService = router.route('account', services.account);
  calls = journal.record(accountService);
  const decide = journal.record(router.route('keys', services.keys)).methods.decide;
  const surface = telegramSurface(
    accountService,
    SECRET,
    () => ({}),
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
      journal,
      store,
      source: { ...activity, service: router.route('activity', services.activity) },
      recipients: router.route('recipients', services.recipients),
      window: appWindow({ store, approvals: () => keyStore.approvals() }),
    },
  );
  const handler = createHandler(surface.config);
  cleanups.push(async () => {
    await surface.close();
    await clients.main[Symbol.asyncDispose]();
    await clients.work[Symbol.asyncDispose]();
    store.close();
    testStore.close();
    keyStore.close();
  });
  const send = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await handler(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${SECRET}`,
          ...headers,
        },
      }),
    );
    return { status: response.status, text: await response.text() };
  };
  return {
    root,
    clients,
    send,
    store,
    testStore,
    keyStore,
    /** `keys.decide` as this service calls it itself. */
    decide: async (ctx: RuntimeContext) => decide?.handler(ctx),
    main,
    work,
    time,
    account: { files: workFiles, claim },
    fetch: handler,
    async [Symbol.asyncDispose]() {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    },
  };
}
