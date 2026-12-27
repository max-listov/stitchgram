import { createContractFactory } from 'stitchkit/contract';
import { z } from 'zod';
import { accountName } from './accounts';
import { approval, chatKey } from './keys';
import { telegramConnection, testGrant } from './testing';

const count = z.number().int().nonnegative();
const activityKind = z.enum(['read', 'local', 'effect', 'access']);
const activityOutcome = z.enum(['running', 'succeeded', 'refused', 'failed', 'unknown']);
/** Declared by the caller. */
const activityClient = z.object({
  app: z.string(),
  via: z.enum(['cli', 'sdk', 'app']),
  version: z.string().nullable(),
  host: z.string().nullable(),
  user: z.string().nullable(),
  harness: z.string().nullable(),
  session: z.string().nullable(),
  /** The app can be newer than the service for a moment. An earlier service does not send this field. */
  conversation: z.string().nullish(),
  cwd: z.string().nullable(),
});
/** Read from the operating system for a caller on the service host. */
const activityProcess = z.object({
  pid: count,
  command: z.string(),
  cwd: z.string().nullable(),
});
/** Identity of the scoped grant at the time of the call. */
const activityGrant = z.object({
  id: z.string(),
  subject: z.string(),
  project: z.string(),
  task: z.string(),
  botName: z.string(),
});
export const activityEntry = z.object({
  id: count,
  at: count,
  durationMs: count.nullable(),
  /** The Telegram account of the call. Null when the call named no existing one. */
  account: accountName.nullable(),
  service: z.enum(['account', 'testAdmin', 'test', 'recipients', 'keys', 'key']),
  operation: z.string(),
  /** Bounded action name inside a scoped `run`. */
  action: z.string().nullable(),
  kind: activityKind,
  outcome: activityOutcome,
  code: z.string().nullable(),
  /** Best available name of who made the call. */
  caller: z.string(),
  /** Best available place the call came from. */
  origin: z.string().nullable(),
  transport: z.enum(['http', 'mcp']),
  principal: z.enum(['operator', 'grant', 'key', 'none']),
  grant: activityGrant.nullable(),
  /** The key for chosen chats that made the call. */
  key: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Peer as supplied by the caller. */
  target: z.string().nullable(),
  targetTitle: z.string().nullable(),
  /** Number of messages or files named by the input. */
  items: count.nullable(),
  /** What the caller said about this step. An earlier service does not send it. */
  purpose: z.string().nullish(),
  client: activityClient.nullable(),
  process: activityProcess.nullable(),
  /** MCP host name reported by the client. */
  mcpClient: z.string().nullable(),
  address: z.string().nullable(),
});
export type ActivityEntry = z.infer<typeof activityEntry>;

export const activityQuery = z.strictObject({
  limit: z.number().int().min(1).max(200).default(50),
  /** Return entries older than this ID. */
  before: z.number().int().positive().optional(),
  /** Hide reads. */
  changesOnly: z.boolean().default(false),
  /** Only refused, failed and unconfirmed calls. */
  problemsOnly: z.boolean().default(false),
  kind: activityKind.optional(),
  outcome: activityOutcome.optional(),
  /** Calls to one of the service's accounts. `account` is the CLI's own option. */
  inAccount: accountName.optional(),
  /** The exact name of a caller. */
  caller: z.string().min(1).max(500).optional(),
  /** Every call from one conversation of an agent, by the ID that its runtime gave. */
  conversation: z.string().min(1).max(200).optional(),
  /** Every call to one chat, by ID or username, also when the caller used its other name. */
  chat: z.string().trim().min(1).max(200).optional(),
  /** Match operation, purpose, target, caller, project or error code. */
  search: z.string().trim().min(1).max(200).optional(),
});
export const activityPage = z.object({
  entries: z.array(activityEntry),
  /** Number of stored entries that match the filter. */
  total: count,
  nextBefore: count.nullable(),
});
const activityCaller = z.object({
  name: z.string(),
  /** Agent runtime that the caller named in its last call. */
  agent: z.string().nullable(),
  lastAt: count,
  calls: count,
  changes: count,
});
/** Why a session cannot be used as it is. Only the owner can repair it, so the service does not try again. */
export const sessionProblem = z.enum([
  'SESSION_MISSING',
  'SESSION_NOT_PRIVATE',
  'SESSION_LOCKED',
  'SESSION_SIGNED_OUT',
  'SESSION_DUPLICATE',
]);
export type SessionProblem = z.infer<typeof sessionProblem>;

export const activityOverview = z.object({
  version: z.string(),
  platform: z.string(),
  host: z.string(),
  pid: count,
  startedAt: count,
  account: z.object({
    id: z.string(),
    name: z.string(),
    username: z.string().nullable(),
  }),
  connection: telegramConnection,
  /** Every configured account, the main one first. */
  accounts: z.array(
    z.object({
      account: accountName,
      state: z.enum(['connecting', 'ready', 'failed']),
      /** Set when only the owner can repair a failed account. Without it the service tries again by itself. */
      problem: sessionProblem.nullable(),
      /** Telegram's data about the account. Null until it has connected once. */
      profile: z
        .object({ id: z.string(), name: z.string(), username: z.string().nullable() })
        .nullable(),
      connection: telegramConnection.nullable(),
    }),
  ),
  day: z.object({
    since: count,
    calls: count,
    changes: count,
    problems: count,
  }),
  /** Writes that wait for the owner's decision, in every account. */
  waitingApprovals: count,
  /** Oldest stored entry. */
  recordedSince: count.nullable(),
});
const activityPeerKind = z.enum(['person', 'bot', 'group', 'channel']);
export const activityAccess = z.object({
  /** Whether direct messages are limited to `recipients`. */
  replyGuard: z.boolean(),
  recipients: z.array(
    z.object({
      id: z.string(),
      /** Name and username from Telegram. Null when the account has no chat with this ID. */
      title: z.string().nullable(),
      username: z.string().nullable(),
      /** The owner's own words. Telegram does not have them. */
      note: z.string(),
    }),
  ),
  grants: z.array(testGrant.extend({ lastUsedAt: count.nullable() })),
  keys: z.array(chatKey),
  approvals: z.array(approval),
  /** Callers seen in the last 30 days. */
  callers: z.array(activityCaller),
});
export const activityPeersQuery = z.strictObject({
  /** Part of a title or username, or a whole ID. Without it, the most recent chats are returned. */
  search: z.string().trim().max(200).default(''),
  kinds: z.array(activityPeerKind).optional(),
  /** Ask Telegram for a username that the account's list does not have. */
  lookUp: z.boolean().default(false),
});
export const activityPeers = z.object({
  peers: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      username: z.string().nullable(),
      kind: activityPeerKind,
    }),
  ),
});
export const activityPhotoQuery = z.strictObject({
  /** A numeric peer ID, `me`, or the username of a chat in the account's list. */
  peer: z.string().trim().min(1).max(200),
});
export const activityPhoto = z.object({
  /** A small JPEG in base64. Null when the peer has no photo or cannot be read. */
  image: z.string().nullable(),
});
export const activitySnapshot = z.object({
  overview: activityOverview,
  entries: z.array(activityEntry),
  /** The newest changes. A burst of reads cannot hide them. */
  changes: z.array(activityEntry),
});
export type ActivityOverview = z.infer<typeof activityOverview>;
export type ActivityAccess = z.infer<typeof activityAccess>;
export type ActivityPeers = z.infer<typeof activityPeers>;
export type ActivityPage = z.infer<typeof activityPage>;
export type ActivityQuery = z.infer<typeof activityQuery>;
export type ActivitySnapshot = z.infer<typeof activitySnapshot>;

const { defineContract } = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
});
/** Reading the journal is not recorded in the journal. */
export const activityContract = defineContract(
  { prefix: 'activity', scope: 'account' },
  {
    list: {
      method: 'POST',
      path: '/list',
      desc: 'Operator: page through recorded operations with caller, origin, target and outcome. No message content.',
      input: activityQuery,
      output: activityPage,
      expose: ['HTTP', 'CLI'],
    },
    overview: {
      method: 'POST',
      path: '/overview',
      desc: 'Operator: inspect the service, Telegram connection and activity for the last 24 hours.',
      output: activityOverview,
      expose: ['HTTP', 'CLI'],
    },
    access: {
      method: 'POST',
      path: '/access',
      desc: 'Operator: list allowed recipients, bot grants, chat keys, waiting approvals and recent callers.',
      output: activityAccess,
      expose: ['HTTP', 'CLI'],
    },
    peers: {
      method: 'POST',
      path: '/peers',
      desc: 'Operator: find a person, a bot or a chat by name, username or ID.',
      input: activityPeersQuery,
      output: activityPeers,
      expose: ['HTTP'],
    },
    photo: {
      method: 'POST',
      path: '/photo',
      desc: 'Operator: read the small profile photo of the account, a person, a bot or a chat.',
      input: activityPhotoQuery,
      output: activityPhoto,
      expose: ['HTTP'],
    },
  },
);
