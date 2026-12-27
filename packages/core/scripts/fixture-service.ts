/**
 * A service with invented data and no Telegram account. It serves the real HTTP, CLI
 * and live interfaces for app development, screenshots and service checks.
 *
 * The data tells one story. One account has work chats and a family chat. Claude works in the first
 * ones and cannot open the last one. Codex tests a support bot.
 *
 * FIXTURE_PORT, FIXTURE_TOKEN and FIXTURE_STATE select the listener, key and data directory.
 * FIXTURE_LIVE=1 adds a call every few seconds. FIXTURE_ANY_APP=1 lets a development app
 * change the people list. Without it only the installed app can, as in the real service.
 * FIXTURE_HOST replaces the name of this computer, and FIXTURE_PHOTOS is a folder with a photo for each chat.
 * FIXTURE_OWNER_SOCKET is where the checks of the app are asked as the owner.
 * FIXTURE_ACCOUNTS=3 adds two more Telegram accounts: one for work, and one that is signed out.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ActivityOverview, telegramContract } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { createContractFactory } from 'stitchkit/contract';
import { createServer, implement } from 'stitchkit/server';
import { Api, TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { z } from 'zod';
import { ChatKeyStore } from '../src/access/key-store';
import { keyServices } from '../src/access/keys';
import { recipientsService } from '../src/access/recipients';
import { accountRouter, type RoutedServices } from '../src/accounts/router';
import { activityJournal, observeConnection } from '../src/activity/journal';
import { KnownPeers } from '../src/activity/peers';
import { activityService } from '../src/activity/service';
import { type ActivityStart, ActivityStore } from '../src/activity/store';
import { machineName } from '../src/core/machine';
import { environment } from '../src/env';
import { telegramSurface } from '../src/server/surface';
import type { WatchConfig } from '../src/telegram/watch-config';
import { testingServices } from '../src/testing/service';
import { TestStore } from '../src/testing/store';
import { appWindow } from '../src/window/window';
import { askTheChecks } from './fixture-owner';

const env = z
  .object({
    FIXTURE_PORT: z.coerce.number().int().positive(),
    FIXTURE_TOKEN: z.string().min(8),
    FIXTURE_STATE: z.string().startsWith('/').optional(),
    FIXTURE_LIVE: z.literal('1').optional(),
    FIXTURE_ANY_APP: z.literal('1').optional(),
    FIXTURE_ACCOUNTS: z.literal('3').optional(),
    FIXTURE_HOST: z.string().min(1).optional(),
    FIXTURE_PHOTOS: z.string().min(1).optional(),
    FIXTURE_OWNER_SOCKET: z.string().startsWith('/').optional(),
  })
  .parse(environment);
if (env.FIXTURE_STATE) mkdirSync(env.FIXTURE_STATE, { recursive: true, mode: 0o700 });
const file = (name: string) =>
  env.FIXTURE_STATE ? join(env.FIXTURE_STATE, name) : ':memory:';

/** Set while past entries are written. */
let clock: number | undefined;
const store = new ActivityStore(file('activity.sqlite'), () => clock ?? Date.now());
const grants = new TestStore(file('testing.sqlite'));
const keys = new ChatKeyStore(file('access.sqlite'));
const peers = new KnownPeers();
const workPeers = new KnownPeers();
const owner = { id: '512000100', name: 'Emma Miller', username: 'emmamiller_demo' };
const news = { id: '-100200300', title: 'Product News', username: 'product_news_demo' };
const team = { id: '-100200400', title: 'Work Team', username: null };
const family = { id: '-100200500', title: 'Family', username: null };
const maya = { id: '512000111', title: 'Maya Chen', username: 'mayachen_demo' };
const tom = { id: '512000333', title: 'Tom Becker', username: null };
const leo = { id: '512000666', title: 'Leo Marsh', username: 'leomarsh_demo' };
const helper = { id: '512000222', title: 'Support Bot', username: 'support_demo_bot' };
const shop = { id: '512000444', title: 'Shop Bot', username: 'shop_demo_bot' };
const booking = { id: '512000555', title: 'Booking Bot', username: 'booking_demo_bot' };
peers.add({ ...news, kind: 'channel' });
for (const peer of [team, family]) peers.add({ ...peer, kind: 'group' });
for (const peer of [maya, tom, leo]) peers.add({ ...peer, kind: 'person' });
for (const peer of [helper, shop, booking]) peers.add({ ...peer, kind: 'bot' });
const colleague = { id: '512000901', name: 'Emma at Work', username: 'emmawork_demo' };
const launch = { id: '-100200600', title: 'Launch Plan', username: null };
const nina = { id: '512000902', title: 'Nina Park', username: 'ninapark_demo' };
workPeers.add({ ...launch, kind: 'group' });
workPeers.add({ ...nina, kind: 'person' });
const allowing = (replyAllowlist: WatchConfig['replyAllowlist']): WatchConfig => ({
  enabled: false,
  wakeTarget: '',
  wakeOn: 'private',
  until: new Date(0).toISOString(),
  replyGuard: true,
  replyAllowlist,
});

const connected = () => ({
  state: 'connected' as const,
  connected: true,
  observedAt: new Date().toISOString(),
});
const accounts: ActivityOverview['accounts'] = [
  {
    account: 'main',
    state: 'ready',
    problem: null,
    profile: owner,
    connection: connected(),
  },
  ...(env.FIXTURE_ACCOUNTS
    ? [
        {
          account: 'work',
          state: 'ready' as const,
          problem: null,
          profile: colleague,
          connection: connected(),
        },
        {
          account: 'travel',
          state: 'failed' as const,
          problem: 'SESSION_SIGNED_OUT' as const,
          profile: null,
          connection: null,
        },
      ]
    : []),
];
/** The booking bot has no photo, so the app shows its first letter. */
const photos: Record<string, string> = {
  me: 'owner',
  [news.id]: 'news',
  [team.id]: 'team',
  [family.id]: 'family',
  [maya.id]: 'maya',
  [tom.id]: 'tom',
  [leo.id]: 'leo',
  [helper.id]: 'support',
  [shop.id]: 'shop',
};
const photo = async (id: string) =>
  env.FIXTURE_PHOTOS && photos[id]
    ? Buffer.from(
        await Bun.file(join(env.FIXTURE_PHOTOS, `${photos[id]}.jpg`)).bytes(),
      ).toString('base64')
    : null;

const cli = (
  harness: string | null,
  session: string | null,
  cwd: string,
  host = 'Studio',
) => ({
  app: 'stitchgram',
  via: 'cli' as const,
  version: '0.3.0',
  host,
  user: 'emma',
  harness,
  session,
  conversation: null,
  cwd,
});
const claude = cli('Claude Code', 'desk:assistant', '/home/tester/projects/site');
const codex = cli('Codex', 'lab:support-bot', '/home/tester/projects/support-bot', 'Lab');
const person = cli(null, null, '/home/tester/site');
type Seed = [
  ago: number,
  ms: number,
  outcome: 'succeeded' | 'refused' | 'failed' | 'unknown',
  code: string | null,
  start: Partial<ActivityStart>,
];
const scoped = {
  transport: 'mcp' as const,
  principal: 'grant' as const,
  service: 'test' as const,
  operation: 'run',
  mcpClient: 'Codex',
  target: helper.id,
  targetTitle: helper.title,
};

function seed() {
  const issue = (
    peer: string,
    bot: string,
    subject: string,
    project: string,
    task: string,
    allowWrites: boolean,
    minutes: number | null,
  ) =>
    grants.issue(
      {
        peer,
        subject,
        project,
        task,
        durationMinutes: minutes,
        maxReads: 100,
        maxWrites: 20,
        allowWrites,
        allowMedia: false,
        effectsAcknowledged: true,
      },
      owner.id,
      bot,
      1,
    ).grant;
  grants.revoke(
    issue(
      helper.id,
      helper.title,
      'desk:old-run',
      'example/site',
      'Payment reminder',
      true,
      60,
    ).id,
    'tester',
  );
  const active = issue(
    helper.id,
    helper.title,
    'lab:support-bot',
    'example/support-bot',
    'Checkout buttons',
    true,
    600,
  );
  issue(
    shop.id,
    shop.title,
    'desk:assistant',
    'example/site',
    'Read-only review',
    false,
    null,
  );
  const grant = {
    id: active.id,
    subject: active.subject,
    project: active.project,
    task: active.task,
    botName: active.botName,
  };
  const limits = { durationMinutes: 7 * 24 * 60, maxReads: 1_000, maxWrites: 50 };
  const digest = keys.issue(
    { ...limits, name: 'News digest', chats: [news], writing: 'deny' },
    owner.id,
  ).key;
  const editor = keys.issue(
    { ...limits, name: 'Channel editor', chats: [news], writing: 'ask' },
    owner.id,
  ).key;
  const work = keys.issue(
    { ...limits, name: 'Work assistant', chats: [team, maya], writing: 'allow' },
    owner.id,
  ).key;
  for (const id of [digest.id, editor.id, work.id]) keys.spend(id, false);
  if (env.FIXTURE_ACCOUNTS)
    keys.issue(
      { ...limits, name: 'Launch notes', chats: [launch], writing: 'deny' },
      colleague.id,
    );
  const post = 'Version 2.0 is out. Your folders now sync on every device.';
  keys.ask(editor.id, {
    operation: 'sendMessage',
    chat: news,
    input: { channel: news.id, message: post },
    messages: [],
    conversation: null,
    fields: [{ name: 'message', value: post }],
  });
  const byKey = ({ id, name }: { id: string; name: string }) => ({
    principal: 'key' as const,
    key: { id, name },
    mcpClient: 'Claude',
  });
  const at = (peer: { id: string; title: string }) => ({
    target: peer.id,
    targetTitle: peer.title,
  });
  const hour = 3_600_000;
  const minute = 60_000;
  const seeds: Seed[] = [
    [
      31 * hour,
      1,
      'refused',
      'UNAUTHORIZED',
      {
        operation: 'getMessages',
        principal: 'none',
        process: { pid: 4821, command: 'node', cwd: '/home/tester/projects/legacy-bot' },
        address: '127.0.0.1',
      },
    ],
    [
      30 * hour,
      30_000,
      'unknown',
      'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
      { operation: 'sendFile', kind: 'effect', client: codex, ...at(news) },
    ],
    [
      29 * hour,
      4,
      'refused',
      'RECIPIENT_NOT_ALLOWED',
      {
        operation: 'sendMessage',
        kind: 'effect',
        client: codex,
        target: '@unknown_person',
      },
    ],
    [
      26 * hour,
      210,
      'succeeded',
      null,
      {
        operation: 'iterMessages',
        client: person,
        target: news.username,
        targetTitle: news.title,
      },
    ],
    [
      9 * hour,
      640,
      'succeeded',
      null,
      {
        operation: 'issue',
        service: 'testAdmin',
        kind: 'access',
        client: person,
        ...at(helper),
      },
    ],
    [
      8 * hour,
      1_900,
      'succeeded',
      null,
      { operation: 'sendMessage', kind: 'effect', client: claude, ...at(tom) },
    ],
    [
      6 * hour,
      8_200,
      'succeeded',
      null,
      {
        operation: 'downloadMedia',
        kind: 'local',
        client: claude,
        ...at(news),
        items: 6,
      },
    ],
    [
      4 * hour,
      5_020,
      'failed',
      'TELEGRAM_FLOOD_WAIT',
      { operation: 'searchGlobal', client: codex, ...at(news) },
    ],
    [
      53 * minute,
      3,
      'refused',
      'QUOTA_EXHAUSTED',
      { ...scoped, action: 'send', kind: 'effect', grant, address: '127.0.0.1' },
    ],
    [
      52 * minute,
      310,
      'succeeded',
      null,
      { ...scoped, action: 'history', grant, address: '127.0.0.1' },
    ],
    [
      41 * minute,
      720,
      'succeeded',
      null,
      { ...scoped, action: 'click', kind: 'effect', grant, address: '127.0.0.1' },
    ],
    [
      26 * minute,
      180,
      'succeeded',
      null,
      {
        operation: 'unreadDialogs',
        client: claude,
        ...(env.FIXTURE_ACCOUNTS ? { account: 'work' } : {}),
      },
    ],
    [
      19 * minute,
      260,
      'succeeded',
      null,
      { operation: 'iterMessages', client: claude, ...at(tom) },
    ],
    [
      18 * minute,
      1_100,
      'succeeded',
      null,
      { operation: 'sendMessage', kind: 'effect', client: claude, ...at(tom) },
    ],
    [
      9 * minute,
      95,
      'succeeded',
      null,
      {
        operation: 'getMessages',
        process: { pid: 5120, command: 'python3', cwd: '/home/tester/scripts/digest' },
        address: '127.0.0.1',
        target: news.username,
        targetTitle: news.title,
        items: 12,
      },
    ],
    [
      6 * minute,
      1,
      'refused',
      'KEY_CHAT_CLOSED',
      { ...byKey(work), operation: 'getMessages', ...at(family), items: 2 },
    ],
    [
      4 * minute,
      140,
      'succeeded',
      null,
      { ...byKey(work), operation: 'iterMessages', ...at(team) },
    ],
    [
      3 * minute,
      870,
      'succeeded',
      null,
      { ...byKey(work), operation: 'sendMessage', kind: 'effect', ...at(team) },
    ],
    [
      40_000,
      2,
      'refused',
      'APPROVAL_REQUIRED',
      {
        ...byKey(editor),
        operation: 'sendMessage',
        kind: 'effect',
        target: `@${news.username}`,
        targetTitle: news.title,
      },
    ],
  ];
  const now = Date.now();
  for (const [ago, ms, outcome, code, start] of seeds) {
    clock = now - ago;
    const id = store.begin(call(start));
    clock += ms;
    store.finish(id, { outcome, code });
  }
  clock = undefined;
}
const call = (over: Partial<ActivityStart>): ActivityStart => ({
  account: 'main',
  service: 'account',
  operation: 'getMessages',
  action: null,
  kind: 'read',
  transport: 'http',
  principal: 'operator',
  grant: null,
  key: null,
  purpose: null,
  target: null,
  targetTitle: null,
  items: null,
  client: null,
  process: null,
  mcpClient: null,
  address: null,
  ...over,
});
if (store.recordedSince() === null) seed();

const { defineContract } = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
});
const { sendMessage, getMessages } = telegramContract.endpoints;
const account = implement(
  defineContract({ prefix: '', scope: 'account' }, { sendMessage, getMessages }),
  {
    sendMessage: () => ({ ok: true as const, messageId: 7 }),
    getMessages: () => ({ ok: true as const, messages: [] }),
  },
);
const anyApp = env.FIXTURE_ANY_APP ? { trusted: async () => true } : {};
const clients: TelegramClient[] = [];
/** One invented account behind the real services: its own chats, people and photos. */
function fixtureAccount(
  name: string,
  me: typeof owner,
  known: KnownPeers,
  people: WatchConfig['replyAllowlist'],
) {
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  clients.push(client);
  const user = (id: string, bot: boolean) =>
    new Api.User({ id: bigInt(id), bot, firstName: known.get(id)?.title ?? me.name });
  // Issuing a key verifies the bot with these three requests.
  Object.assign(client, {
    getMe: async () => user(me.id, false),
    getEntity: async (id: unknown) =>
      user(String(id), known.get(String(id))?.kind === 'bot'),
    getMessages: async () => [],
  });
  let policy = allowing(people);
  const activity = activityService({
    host: env.FIXTURE_HOST ?? machineName(),
    store,
    keys,
    peers: known,
    account: me,
    connection: connected,
    accounts: () => accounts,
    grants: () => grants.overview(),
    findUsername: async () => null,
    photo: async (id) => (me === owner || id !== 'me' ? photo(id) : null),
    recipients: () => policy,
  });
  const services: RoutedServices = {
    account,
    ...testingServices(client, grants),
    ...keyServices({
      store: keys,
      accountId: me.id,
      peers: known,
      ...anyApp,
      findUsername: async () => null,
      findId: async () => null,
      call: async (operation, ctx) => calls.methods[operation]?.handler(ctx),
      wait: (work, signal) => work(signal ?? new AbortController().signal),
    }),
    recipients: recipientsService({
      peer: async (id) => known.get(id),
      ...anyApp,
      list: {
        load: () => policy,
        save: (next) => {
          policy = next;
        },
      },
    }),
    activity: activity.service,
  };
  return { name, id: me.id, peers: known, services, activity };
}
const main = fixtureAccount('main', owner, peers, [
  { id: Number(maya.id), note: 'Design review on Friday' },
  { id: Number(tom.id), note: '' },
]);
const router = accountRouter(
  [
    main,
    ...(env.FIXTURE_ACCOUNTS
      ? [
          fixtureAccount('work', colleague, workPeers, [
            { id: Number(nina.id), note: 'Launch on Monday' },
          ]),
          { name: 'travel', id: null, peers: new KnownPeers(), services: null },
        ]
      : []),
  ],
  { bot: (id) => grants.get(id).account, chats: (id) => keys.get(id).account },
);
const route = (kind: keyof RoutedServices) => router.route(kind, main.services[kind]);
const journal = activityJournal({
  store,
  account: router.find,
  grant: (id) => grants.get(id),
  chatKey: (id) => keys.get(id),
});
const calls = journal.record(route('account'));
const surface = telegramSurface(
  route('account'),
  env.FIXTURE_TOKEN,
  () => ({ application: { ready: true } }),
  {
    testAdmin: route('testAdmin'),
    test: route('test'),
    chats: {
      keys: route('keys'),
      key: route('key'),
      writes: (id) => keys.get(id).writing !== 'deny',
    },
    resolve: {
      bot: (token) => grants.resolve(token),
      chats: (token) => keys.resolve(token),
    },
  },
  {
    journal,
    store,
    source: { ...main.activity, service: route('activity') },
    recipients: route('recipients'),
    window: appWindow({ store, approvals: () => keys.approvals() }),
  },
);
const server = createServer({
  hostname: '127.0.0.1',
  port: env.FIXTURE_PORT,
  ...surface.config,
  wrapFetch: observeConnection,
  logging: false,
});
const live =
  env.FIXTURE_LIVE &&
  setInterval(() => {
    const id = store.begin(
      call({
        operation: 'iterMessages',
        client: claude,
        target: news.id,
        targetTitle: news.title,
      }),
    );
    setTimeout(() => store.finish(id, { outcome: 'succeeded', code: null }), 700);
  }, 4_000);
const endAsking =
  env.FIXTURE_OWNER_SOCKET && (await askTheChecks(env.FIXTURE_OWNER_SOCKET));
console.log(`Fixture service: ${server.url}`);
async function stop() {
  clearInterval(live);
  if (endAsking) await endAsking();
  surface.disconnect();
  await server.shutdown({ gracePeriodMs: 500, forceTimeoutMs: 500 });
  await surface.close();
  for (const client of clients) await client.destroy();
  store.close();
  grants.close();
  keys.close();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
