import { ALL_TRANSPORTS, createContractFactory } from 'stitchkit/contract';
import { z } from 'zod';
import { chatEndpoints } from './contract/chats';
import { messageEndpoints } from './contract/messages';
import { channel } from './schemas/common';

const count = z.number().int().nonnegative();
const id = z.number().int().positive();
const YEAR_MINUTES = 365 * 24 * 60;
export const chatKeyToken = z.string().regex(/^tgk_[A-Za-z0-9_-]{43}$/);

const writing = z
  .enum(['deny', 'ask', 'allow'])
  .describe(
    'deny: read only. ask: the owner approves each write. allow: write without asking.',
  );
const chats = z
  .array(channel)
  .min(1)
  .max(100)
  .nullable()
  .describe(
    "Chats by ID or username. null opens every chat except Telegram's own service chat.",
  );
const duration = id
  .max(YEAR_MINUTES)
  .nullable()
  .describe('Counted from now, up to one year. null lasts until revoked.');
const limit = id
  .max(1_000_000)
  .nullable()
  .describe('The total for the whole life of the key. null has no limit.');

export const chatKeyDraft = z.strictObject({
  name: z.string().trim().min(1).max(200).describe('Who uses the key and for what'),
  chats,
  writing: writing.default('deny'),
  durationMinutes: duration.default(24 * 60),
  maxReads: limit.default(1_000),
  maxWrites: limit.default(50),
});
/** An omitted field keeps its value. The account of a key never changes. */
export const chatKeyUpdate = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(200).optional(),
  chats: chats.optional(),
  writing: writing.optional(),
  durationMinutes: duration.optional(),
  maxReads: limit.optional(),
  maxWrites: limit.optional(),
});
export const chatKeyChat = z.object({
  id: z.string(),
  title: z.string(),
  username: z.string().nullable(),
});
export const chatKey = z.object({
  id: z.string(),
  name: z.string(),
  /** Telegram user ID of the account that the key opens. */
  account: z.string(),
  chats: z.array(chatKeyChat).nullable(),
  writing,
  createdAt: count,
  expiresAt: count.nullable(),
  revokedAt: count.nullable(),
  lastUsedAt: count.nullable(),
  maxReads: count.nullable(),
  maxWrites: count.nullable(),
  reads: count,
  writes: count,
});
const approvalState = z.enum([
  'waiting',
  'running',
  'succeeded',
  'refused',
  'failed',
  'unknown',
  'denied',
  'expired',
  'withdrawn',
]);
export const OPERATOR_APPROVAL_KEY = 'operator';

export const approvalCaller = z.object({
  agent: z.string().nullable(),
  project: z.string().nullable(),
  session: z.string().nullable(),
});
export const approvalRecipient = z.object({
  chat: chatKeyChat,
  /** Message text for this recipient. */
  message: z.string(),
  /** True when the recipient is a personal contact outside the account's reply allowlist. */
  outsideAllowlist: z.boolean(),
});

/** One write (or batch of messages) that waits for the owner, or the trace of a decided one without its content. */
export const approval = z.object({
  id: z.string(),
  key: z.object({ id: z.string(), name: z.string() }),
  /** Telegram user ID of the account that will perform the write. */
  account: z.string().nullish(),
  /** Who asked for this write (agent, project, session). */
  caller: approvalCaller.nullish(),
  operation: z.string(),
  chat: chatKeyChat,
  /** True when the single target chat is a personal contact outside replyAllowlist. */
  outsideAllowlist: z.boolean().optional(),
  /** Batch recipients and texts (for sendMessages). Empty after the decision or for single-chat writes. */
  items: z.array(approvalRecipient).optional(),
  /** What the call will do, as the caller wrote it. Empty after the decision. */
  fields: z.array(z.object({ name: z.string(), value: z.string() })),
  /** The existing messages that the call touches. Empty after the decision. */
  messages: z.array(z.object({ id, text: z.string() })),
  /** The conversation of the agent that asked. An earlier service does not send it. */
  conversation: z.string().nullish(),
  createdAt: count,
  expiresAt: count,
  state: approvalState,
  code: z.string().nullable(),
});
export type ChatKeyDraft = z.output<typeof chatKeyDraft>;
export type ChatKeyUpdate = z.output<typeof chatKeyUpdate>;
export type ChatKeyChat = z.infer<typeof chatKeyChat>;
export type ChatKey = z.infer<typeof chatKey>;
export type ApprovalCaller = z.infer<typeof approvalCaller>;
export type ApprovalRecipient = z.infer<typeof approvalRecipient>;
export type Approval = z.infer<typeof approval>;

const owner = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
}).defineContract;
const telegram = createContractFactory<'telegram'>().configure({
  toolExposure: { default: ['HTTP'] },
}).defineContract;

export const keysContract = owner(
  { prefix: 'keys', scope: 'account' },
  {
    list: {
      method: 'POST',
      path: '/list',
      desc: 'Operator: list keys for chosen chats.',
      input: z.strictObject({}),
      output: z.array(chatKey),
      expose: ALL_TRANSPORTS,
    },
    issue: {
      method: 'POST',
      path: '/issue',
      desc: 'Operator: create a key that opens only the named chats. The key is returned once.',
      input: chatKeyDraft,
      output: z.object({ key: chatKey, token: z.string() }),
      expose: ALL_TRANSPORTS,
    },
    update: {
      method: 'POST',
      path: '/update',
      desc: 'Operator: change the name, chats, writing, end or limits of an active key. Its token stays the same.',
      input: chatKeyUpdate,
      output: chatKey,
      expose: ALL_TRANSPORTS,
    },
    revoke: {
      method: 'POST',
      path: '/revoke',
      desc: 'Operator: revoke a key. Its waiting requests end.',
      input: z.strictObject({ id: z.uuid() }),
      output: z.object({ ok: z.boolean() }),
      expose: ALL_TRANSPORTS,
    },
    approvals: {
      method: 'POST',
      path: '/approvals',
      desc: "Operator: list writes that wait for the owner's decision.",
      input: z.strictObject({
        decided: z
          .boolean()
          .default(false)
          .describe('Also list decided and expired ones'),
      }),
      output: z.array(approval),
      expose: ALL_TRANSPORTS,
    },
    decide: {
      method: 'POST',
      path: '/decide',
      desc: 'Owner: allow or deny one waiting write. An allowed write is sent at once, one time. On a Mac only the installed app can decide.',
      input: z.strictObject({ id: z.uuid(), allow: z.boolean() }),
      output: approval,
      expose: ['HTTP', 'CLI'],
      timeout: 75_000,
    },
  },
);

export const keyContract = telegram(
  { prefix: 'key', scope: 'telegram' },
  {
    status: {
      method: 'POST',
      path: '/status',
      desc: 'Show what your own key opens: chats, writing, end and remaining calls.',
      input: z.strictObject({}),
      output: chatKey,
      expose: ALL_TRANSPORTS,
    },
    approval: {
      method: 'POST',
      path: '/approval',
      desc: "Wait for the owner's decision about your write or batch send. The service sends an allowed write itself; do not repeat the call.",
      input: z.strictObject({
        id: z.uuid().describe('approvalId from the APPROVAL_REQUIRED refusal'),
        waitSeconds: z.number().int().min(0).max(60).default(25),
      }),
      output: z.object({
        id: z.string(),
        state: approvalState,
        code: z.string().nullable(),
        result: z
          .json()
          .describe("The operation's result after success, kept for one hour"),
      }),
      expose: ALL_TRANSPORTS,
      // The answer comes late on purpose. Every client waits longer than the longest wait.
      timeout: 75_000,
    },
    withdraw: {
      method: 'POST',
      path: '/withdraw',
      desc: "Take back your own write that still waits for the owner's decision. It is never sent.",
      input: z.strictObject({
        id: z.uuid().describe('approvalId from the APPROVAL_REQUIRED refusal'),
      }),
      output: z.object({ ok: z.boolean() }),
      expose: ALL_TRANSPORTS,
    },
  },
);

/** The account operations that a key for chosen chats can reach. Every other operation is closed to it. */
export const chatKeyOperations = telegram(
  { prefix: '', scope: 'telegram' },
  {
    getMe: chatEndpoints.getMe,
    getChat: chatEndpoints.getChat,
    iterDialogs: chatEndpoints.iterDialogs,
    unreadDialogs: chatEndpoints.unreadDialogs,
    listMembers: chatEndpoints.listMembers,
    listTopics: chatEndpoints.listTopics,
    getMessages: messageEndpoints.getMessages,
    iterMessages: messageEndpoints.iterMessages,
    waitForMessage: messageEndpoints.waitForMessage,
    getButtons: messageEndpoints.getButtons,
    listScheduled: messageEndpoints.listScheduled,
    sendMessage: messageEndpoints.sendMessage,
    sendMessages: messageEndpoints.sendMessages,
    sendPoll: messageEndpoints.sendPoll,
    editMessage: messageEndpoints.editMessage,
    deleteMessages: messageEndpoints.deleteMessages,
    deleteScheduled: messageEndpoints.deleteScheduled,
    saveDraft: messageEndpoints.saveDraft,
    forwardMessages: messageEndpoints.forwardMessages,
    react: messageEndpoints.react,
    pinMessage: messageEndpoints.pinMessage,
    markRead: messageEndpoints.markRead,
    clickButton: messageEndpoints.clickButton,
  },
);
