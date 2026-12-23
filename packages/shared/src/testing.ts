import { ALL_TRANSPORTS, createContractFactory } from 'stitchkit/contract';
import { z } from 'zod';
import { telegramButtonKind, telegramButtonStyle } from './schemas/buttons';

const id = z.number().int().positive();
export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const actionKey = z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/);
export const testToken = z.string().regex(/^tgt_[A-Za-z0-9_-]{43}$/);
export const telegramConnection = z.object({
  state: z.enum(['disconnected', 'connecting', 'connected', 'reconnecting', 'dead']),
  connected: z.boolean(),
  observedAt: z.iso.datetime(),
});
const click = z.strictObject({
  operation: z.literal('click'),
  messageId: id,
  row: z.number().int().nonnegative(),
  col: z.number().int().nonnegative(),
  fingerprint,
});

function actions<T extends typeof click | typeof linkedClick>(button: T) {
  return z.discriminatedUnion('operation', [
    z.strictObject({
      operation: z.literal('history'),
      limit: id.max(50).default(20),
    }),
    z.strictObject({ operation: z.literal('message'), messageId: id }),
    z.strictObject({
      operation: z.literal('send'),
      text: z.string().min(1).max(4096),
    }),
    button,
    z.strictObject({
      operation: z.literal('media'),
      messageId: id,
      original: z.boolean().optional(),
      fingerprint: fingerprint.optional(),
    }),
    z.strictObject({
      operation: z.literal('upload'),
      fileName: z
        .string()
        .min(1)
        .max(200)
        .regex(/^[^/\\]+$/)
        .refine(
          (value) => [...value].every((char) => char.charCodeAt(0) >= 32),
          'Filename contains a control character',
        ),
      base64: z
        .string()
        .min(4)
        .max(9_786_712)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      mime: z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/),
      kind: z.enum(['photo', 'document', 'audio', 'voice', 'video', 'videoNote']),
      caption: z.string().max(1024).optional(),
      duration: z.number().nonnegative().optional(),
      width: id.optional(),
      height: id.optional(),
    }),
  ]);
}
const linkedClick = click.extend({ pressIntent: fingerprint.optional() });
/** User-facing actions exclude the coordination fingerprint supplied by a relay. */
export const testPublicAction = actions(click);
export const testAction = actions(linkedClick);
export const testCall = z.strictObject({
  actionKey,
  action: testAction,
});
const botUsername = z
  .string()
  .transform((value) => value.replace(/^@/, ''))
  .pipe(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{3,31}$/));
const YEAR_MINUTES = 365 * 24 * 60;
export const testGrantDraft = z.strictObject({
  peer: z
    .string()
    .regex(/^[1-9][0-9]{0,19}$/)
    .describe('Numeric bot ID.'),
  subject: z.string().min(1).max(200),
  project: z.string().min(1).max(200),
  task: z.string().min(1).max(300),
  /** Up to one year. Null lasts until revoked. */
  durationMinutes: id.max(YEAR_MINUTES).nullable().default(30),
  maxReads: id.max(1000).nullable().default(100),
  maxWrites: id.max(100).nullable().default(10),
  allowLinks: z.boolean().optional(),
  includeHistory: z.boolean().optional(),
  environment: z.enum(['development', 'production']).optional(),
  allowWrites: z.boolean().default(false),
  allowMedia: z.boolean().default(false),
  effectsAcknowledged: z.literal(true),
});
export const testGrantInput = testGrantDraft.extend({
  operator: z.string().min(1).max(200).optional(),
  botUsername: botUsername
    .optional()
    .describe(
      'Bot username (@name or name). Required for a first interaction. The resolved bot must match the numeric peer.',
    ),
});
/** An omitted field keeps its value. The bot, holder, project and task never change. */
export const testGrantUpdate = z.strictObject({
  id: z.uuid(),
  operator: z.string().min(1).max(200).optional(),
  /** Counted from now, up to one year. Null lasts until revoked. */
  durationMinutes: id.max(YEAR_MINUTES).nullable().optional(),
  /** The total for the whole grant, including the calls already made. */
  maxReads: id.max(1_000_000).nullable().optional(),
  maxWrites: id.max(1_000_000).nullable().optional(),
  allowWrites: z.boolean().optional(),
  allowMedia: z.boolean().optional(),
  allowLinks: z.boolean().optional(),
  effectsAcknowledged: z.literal(true),
});
export const testGrant = z.object({
  issuedBy: z.string(),
  environment: z.enum(['development', 'production']).optional(),
  revokedBy: z.string().nullable(),
  id: z.string(),
  account: z.string(),
  peer: z.string(),
  botName: z.string(),
  /** Resolve a missing peer again using the verified username from the grant. */
  botUsername: z.string().optional(),
  subject: z.string(),
  project: z.string(),
  task: z.string(),
  createdAt: z.number(),
  expiresAt: z.number().nullable(),
  revokedAt: z.number().nullable(),
  minMessageId: z.number(),
  maxReads: z.number().nullable(),
  maxWrites: z.number().nullable(),
  allowLinks: z.boolean().optional(),
  reads: z.number(),
  writes: z.number(),
  allowWrites: z.boolean(),
  allowMedia: z.boolean(),
});
export const testStatus = testGrant.extend({ connection: telegramConnection });
const button = z.object({
  row: z.number(),
  col: z.number(),
  text: z.string(),
  kind: telegramButtonKind,
  fingerprint: z.string(),
  style: telegramButtonStyle.optional(),
  icon_custom_emoji_id: z.string().optional(),
});
const testRichMedia = z.object({
  kind: z.enum(['photo', 'video', 'animation', 'audio', 'voice', 'document']),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  fingerprint: fingerprint.optional(),
});
const testRichBlock = z.object({
  kind: z.enum([
    'heading',
    'paragraph',
    'preformatted',
    'footer',
    'divider',
    'quote',
    'details',
    'media',
    'cover',
    'collage',
    'slideshow',
    'list',
    'ordered-list',
    'list-item',
    'table',
    'table-row',
    'table-cell',
    'embed',
    'math',
    'thinking',
  ]),
  text: z.string().optional(),
  level: z.number().int().min(1).max(6).optional(),
  caption: z.string().optional(),
  credit: z.string().optional(),
  open: z.boolean().optional(),
  media: testRichMedia.optional(),
  get blocks(): z.ZodOptional<z.ZodArray<typeof testRichBlock>> {
    return z.array(testRichBlock).optional();
  },
});
export type TestRichBlock = z.infer<typeof testRichBlock>;
export type TestRichMedia = z.infer<typeof testRichMedia>;

export const testMessage = z.object({
  id: id,
  date: z.number(),
  editDate: z.number().nullable(),
  text: z.string(),
  outbound: z.boolean(),
  media: z.enum(['photo', 'document', 'other']).nullable(),
  blocks: z.array(testRichBlock).optional(),
  buttons: z.array(button),
});
export const actionReceipt = z.object({
  actionKey: z.string(),
  outcome: z.enum(['succeeded', 'refused', 'unknown', 'running']),
  messageId: id.optional(),
  callbackText: z.string().optional(),
  retryAfterMs: z.number().nonnegative().optional(),
  code: z.string().optional(),
  press: z.object({ intent: fingerprint, messageId: id }).optional(),
});
export const testReceipt = z.object({
  receipt: actionReceipt
    .extend({
      operation: z.enum(testAction.options.map((action) => action.shape.operation.value)),
    })
    .nullable(),
});
export const testResult = actionReceipt.extend({
  messages: z.array(testMessage).optional(),
  media: z
    .object({
      mime: z.string(),
      base64: z.string(),
      fileName: z.string().optional(),
    })
    .optional(),
  navigation: z.object({ url: z.url() }).optional(),
});
export const testAudit = z.object({
  actor: z.string(),
  actionKey: z.string(),
  operation: z.string(),
  at: z.number(),
  outcome: z.string(),
  code: z.string().nullable(),
});
export type TestAction = z.input<typeof testAction>;
export type TestPublicAction = z.input<typeof testPublicAction>;
export type TestCall = z.input<typeof testCall>;
export type TestGrantDraft = z.input<typeof testGrantDraft>;
export type TestGrantInput = z.input<typeof testGrantInput>;
export type TestGrantUpdate = z.input<typeof testGrantUpdate>;
export type TestGrant = z.infer<typeof testGrant>;
export type TestStatus = z.infer<typeof testStatus>;
export type TestMessage = z.infer<typeof testMessage>;
export type TestReceipt = z.infer<typeof testReceipt>;
export type TestResult = z.infer<typeof testResult>;
export type TestAudit = z.infer<typeof testAudit>;
export type TelegramConnection = z.infer<typeof telegramConnection>;

const owner = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
}).defineContract;
const runner = createContractFactory<'test'>().configure({
  toolExposure: { default: ['HTTP'] },
}).defineContract;
export const testAdminContract = owner(
  { prefix: 'test-admin', scope: 'account' },
  {
    grants: {
      method: 'POST',
      path: '/grants',
      desc: 'Operator: list Telegram test grants.',
      input: z.strictObject({}),
      output: z.array(testGrant),
      expose: ALL_TRANSPORTS,
    },
    issue: {
      method: 'POST',
      path: '/issue',
      desc: 'Operator: authorize one verified bot and acknowledged effects. Token returned once.',
      input: testGrantInput,
      output: z.object({ grant: testGrant, token: z.string() }),
      expose: ALL_TRANSPORTS,
    },
    update: {
      method: 'POST',
      path: '/update',
      desc: 'Operator: change the end, limits and permissions of an active grant. Its token stays the same.',
      input: testGrantUpdate,
      output: testGrant,
      expose: ALL_TRANSPORTS,
    },
    revoke: {
      method: 'POST',
      path: '/revoke',
      desc: 'Operator: revoke a test grant.',
      input: z.strictObject({
        id: z.uuid(),
        operator: z.string().min(1).max(200).optional(),
      }),
      output: z.object({ ok: z.boolean() }),
      expose: ALL_TRANSPORTS,
    },
    audit: {
      method: 'POST',
      path: '/audit',
      desc: 'Operator: bounded test action receipts without credentials or message content.',
      input: z.strictObject({ id: z.uuid() }),
      output: z.array(testAudit),
      expose: ALL_TRANSPORTS,
    },
  },
);
export const testRunnerContract = runner(
  { prefix: 'test', scope: 'test' },
  {
    status: {
      method: 'POST',
      path: '/status',
      desc: 'Inspect your own Telegram bot test grant and the current transport connection.',
      input: z.strictObject({}),
      output: testStatus,
      expose: ALL_TRANSPORTS,
    },
    receipt: {
      method: 'POST',
      path: '/receipt',
      desc: 'Read the stored outcome of an action in your own grant by action key.',
      input: z.strictObject({ actionKey }),
      output: testReceipt,
      expose: ALL_TRANSPORTS,
    },
    run: {
      method: 'POST',
      path: '/run',
      maxJsonBodyBytes: 10 * 1024 * 1024,
      desc: 'Run one bounded idempotent action in your granted bot; never retry unknown effects with a new action key.',
      input: testCall,
      output: testResult,
      expose: ALL_TRANSPORTS,
    },
  },
);
