import { z } from 'zod';

export const mediaSchema = z.object({
  kind: z.enum([
    'photo',
    'video',
    'animation',
    'voice',
    'audio',
    'document',
    'unsupported',
  ]),
  mime: z.string(),
  extension: z.string().regex(/^[a-z0-9]+$/),
  expectedBytes: z.string().regex(/^\d+$/).nullable(),
  duration: z.number().nonnegative().nullable(),
});

export const sourceMessageSchema = z.object({
  id: z.number().int().positive(),
  date: z.number().int(),
  text: z.string(),
  groupedId: z.string().nullable(),
  observedAt: z.iso.datetime(),
  raw: z.record(z.string(), z.unknown()),
  media: mediaSchema.nullable(),
});
export type SourceMessage = z.infer<typeof sourceMessageSchema>;

export const assetSchema = z.object({
  status: z.enum(['pending', 'downloaded', 'unavailable', 'error']),
  path: z
    .string()
    .regex(/^messages\/\d+\/(original|observations\/[\dTZ.-]+)\.[a-z0-9]+$/),
  bytes: z.number().int().nonnegative().nullable(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  error: z.string().nullable(),
});
export type Asset = z.infer<typeof assetSchema>;

export const recordSchema = sourceMessageSchema.extend({
  asset: assetSchema.nullable(),
  /** When a refresh learned that Telegram no longer has the message. */
  deletedObservedAt: z.iso.datetime().optional(),
});
export type ArchiveRecord = z.infer<typeof recordSchema>;

export const checkpointSchema = z.object({
  schemaVersion: z.literal(1),
  channel: z.string(),
  /** Telegram user ID of the account that saved a private chat or a small group. Its message IDs mean something only there. */
  account: z.string().optional(),
  title: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  headId: z.number().int().nonnegative(),
  offsetId: z.number().int().nonnegative(),
  startOffsetId: z.number().int().nonnegative(),
  historyTotal: z.number().int().nonnegative().nullable(),
  historyExhausted: z.boolean(),
  /** An unfinished addition of newer messages: the head it will reach and the place where it continues. */
  catchUp: z
    .object({
      headId: z.number().int().positive(),
      offsetId: z.number().int().positive(),
    })
    .optional(),
  messageIds: z
    .array(z.number().int().positive())
    .refine((ids) => new Set(ids).size === ids.length, 'duplicate message IDs'),
});
export type Checkpoint = z.infer<typeof checkpointSchema>;

export const archiveInputSchema = z.object({
  channel: z.string().trim().min(1),
  dir: z.string().trim().min(1),
  limit: z.number().int().nonnegative().default(0),
  pageSize: z.number().int().min(1).max(100).default(100),
  offsetId: z.number().int().nonnegative().default(0),
});
export type ArchiveInput = z.infer<typeof archiveInputSchema>;

export interface ArchiveSource {
  channel: string;
  /** The account whose own numbering the message IDs follow. Absent for a channel, which numbers its messages itself. */
  account?: () => Promise<string>;
  title: string;
  /** Saved messages as they are now, at most 100. `deleted` has only IDs that Telegram itself reports as absent. */
  read?: (
    ids: readonly number[],
  ) => Promise<{ messages: SourceMessage[]; deleted: number[] }>;
  page: (
    offsetId: number,
    limit: number,
    headId: number,
  ) => Promise<{
    messages: SourceMessage[];
    total: number | null;
  }>;
  download: (id: number, path: string) => Promise<void>;
}
