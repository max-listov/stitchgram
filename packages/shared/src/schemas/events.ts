import { DirectoryInboxStateSchema } from 'stitchkit/application';
import { z } from 'zod';
import { accountName } from '../accounts';

const limit = z.int().positive();
const sinkUrl = z.url().refine((value) => {
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}, 'Use an HTTP endpoint without embedded credentials');

export const eventConfigSchema = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    directory: z.string().min(1),
    consumerKey: z.string().min(1).max(128),
    wakeOn: z.enum(['private', 'all']),
    until: z.iso.datetime({ offset: true }),
    sink: z.strictObject({
      url: sinkUrl,
      token: z.string().min(1).optional(),
      idempotent: z.literal(true),
      timeoutMs: limit.max(60_000),
    }),
    limits: z.strictObject({
      maxPendingEntries: limit.max(100_000),
      maxEntryBytes: limit.max(16 * 1024 * 1024),
      maxAttempts: limit.max(100),
      retain: limit.max(100_000),
      leaseMs: limit.min(100).max(2_147_483_647),
      pollIntervalMs: limit.min(10).max(60_000),
      overflow: z.literal('refuse-and-degrade'),
    }),
  }),
]);
export type EventConfig = z.infer<typeof eventConfigSchema>;
export type EnabledEventConfig = Extract<EventConfig, { enabled: true }>;
export const telegramEventSchema = z.strictObject({
  kind: z.literal('new-message'),
  /** Name of an additional account. Absent for the main one. */
  account: accountName.optional(),
  chatId: z.string().min(1),
  messageId: z.int().positive(),
  isPrivate: z.boolean(),
  observedAt: z.iso.datetime(),
  message: z.record(z.string(), z.json()),
});
export type TelegramEvent = z.infer<typeof telegramEventSchema>;
export const eventAckSchema = z.strictObject({
  acknowledged: z.literal(true),
  deliveryKey: z.string().min(1),
});
export const eventControlInput = z.strictObject({});
export const eventStatusOutput = z.strictObject({
  ok: z.literal(true),
  enabled: z.boolean(),
  windowOpen: z.boolean(),
  acceptFailures: z.int().nonnegative(),
  directory: z.string().optional(),
  state: DirectoryInboxStateSchema.optional(),
});
export const eventFlushOutput = z.strictObject({
  ok: z.literal(true),
  handled: z.int().nonnegative(),
});
