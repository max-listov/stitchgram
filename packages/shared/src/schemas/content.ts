import { z } from 'zod';
import { archiveInputSchema } from './archive';
import {
  base,
  channel,
  dir,
  id,
  messageIds,
  ok,
  operationInputs,
  parseMode,
  time,
} from './common';
import { eventControlInput, eventFlushOutput, eventStatusOutput } from './events';

const directory = z.strictObject({ dir });
/** Telegram finds a chat the account has not joined only by its username. */
const savedArchive = directory.extend({
  channel: channel
    .optional()
    .describe(
      'Username of the archived chat, when its saved ID is not enough to find it',
    ),
});
/** Consumer folders, archives and durable events: data that lives outside Telegram. */
export const contentInputs = operationInputs({
  eventsStatus: eventControlInput,
  eventsFlush: eventControlInput,
  sendFolder: base.extend({ dir, parseMode }),
  editFolder: z.strictObject({
    dir,
    channel: channel.optional(),
    messageId: id.optional(),
    parseMode,
  }),
  saveHistory: base
    .extend({
      since: time.describe('The first moment of the period'),
      until: time
        .optional()
        .describe('The moment after the period. Without it, everything up to now'),
      file: dir.describe('Absolute path of a new JSON file'),
      offsetId: id
        .optional()
        .describe('nextOffsetId of an earlier call that did not reach the first moment'),
    })
    .refine(
      (p) => p.until === undefined || Date.parse(p.since) < Date.parse(p.until),
      'until must be later than since',
    ),
  downloadMedia: base.extend({ messageIds, dir }),
  transcribeMessages: base.extend({ messageIds }),
  savePost: base.extend({ messageIds, dir }),
  syncMeta: base.extend({ dir }),
  scrapeChannel: base.extend({ dir, sinceId: id.optional() }),
  archiveChannel: archiveInputSchema.strict(),
  refreshArchive: savedArchive,
  verifyArchive: directory,
  archiveComments: savedArchive,
  transcribeArchive: directory.extend({ videoIds: z.array(id).optional() }),
});

const savedMessage = z.object({ id, date: z.iso.datetime() }).nullable();
const publishResult = z.object({
  ok,
  action: z.string(),
  channel: z.string(),
  messageIds,
  title: z.string().optional(),
  at: z.iso.datetime(),
  media: z.array(z.string()).optional(),
  textMode: z.enum(['caption', 'text_only', 'media_only']).optional(),
});
export const verificationSchema = z.object({
  channel: z.string(),
  messages: z.number().int(),
  posts: z.number().int(),
  media: z.number().int(),
  downloaded: z.number().int(),
  /** Saved messages that Telegram no longer has. */
  deleted: z.number().int(),
  /** Attachments that were not saved before their message was deleted or got another attachment. */
  lost: z.number().int(),
  historyExhausted: z.boolean(),
  complete: z.boolean(),
  errors: z.array(z.object({ id: z.number().int(), error: z.string() })),
});
export const contentOutputs = {
  eventsStatus: eventStatusOutput,
  eventsFlush: eventFlushOutput,
  sendFolder: publishResult,
  editFolder: publishResult,
  saveHistory: z.object({
    ok,
    file: z.string(),
    messages: z.number().int().nonnegative(),
    first: savedMessage.describe('The oldest saved message'),
    last: savedMessage.describe('The newest saved message'),
    complete: z
      .boolean()
      .describe(
        'true only when nothing of the period is left: the file has all of it, or all that is older than offsetId',
      ),
    nextOffsetId: id
      .nullable()
      .describe(
        'Set when complete is false: save the older part to another file with this offsetId',
      ),
  }),
  transcribeMessages: z.object({
    ok,
    failed: z.number().int().nonnegative(),
    results: z.array(
      z.discriminatedUnion('status', [
        z.object({
          id,
          status: z.literal('done'),
          text: z.string(),
          engine: z.string(),
        }),
        z.object({
          id,
          status: z.literal('error'),
          error: z.enum([
            'MESSAGE_NOT_FOUND',
            'NO_SOUND',
            'MEDIA_UNAVAILABLE',
            'TRANSCRIPTION_EMPTY',
            'TRANSCRIPTION_FAILED',
          ]),
        }),
      ]),
    ),
  }),
  downloadMedia: z.object({
    ok,
    media: z.number().int(),
    files: z.array(z.string()),
    dir: z.string(),
    text: z.string(),
  }),
  savePost: z.object({
    ok,
    saved: z.array(
      z.object({
        folder: z.string(),
        messageId: id,
        messageIds,
        title: z.string(),
      }),
    ),
  }),
  syncMeta: z.object({
    ok,
    total: z.number().int(),
    matched: z.number().int(),
    unmatched: z.array(z.string()),
    results: z.array(
      z.object({
        folder: z.string(),
        matched: z.boolean(),
        messageId: id.optional(),
      }),
    ),
  }),
  scrapeChannel: z.object({ ok, total: z.number().int(), dir: z.string() }),
  archiveChannel: verificationSchema.extend({ ok }),
  refreshArchive: verificationSchema.extend({
    ok,
    /** What this pass found. `unread` counts messages that Telegram did not answer about. */
    changes: z.object({
      checked: z.number().int(),
      edited: z.number().int(),
      deleted: z.number().int(),
      added: z.number().int(),
      unread: z.number().int(),
    }),
  }),
  verifyArchive: verificationSchema.extend({ ok }),
  archiveComments: z.object({
    ok,
    observedAt: z.iso.datetime(),
    requested: z.literal(true),
    threads: z.array(
      z.object({
        id,
        status: z.string(),
        messages: z.number().int().optional(),
        error: z.string().optional(),
      }),
    ),
  }),
  transcribeArchive: z.object({
    ok,
    observedAt: z.iso.datetime(),
    results: z.array(z.object({ id, status: z.string(), error: z.string().optional() })),
  }),
};
