import { z } from 'zod';
import { mediaSchema } from './archive';
import { telegramButton } from './buttons';
import {
  base,
  channel,
  confirm,
  dir,
  id,
  messageIds,
  messageResult,
  ok,
  operationInputs,
  parseMode,
  time,
} from './common';

/** Where and when a new message appears. Every send operation takes the same fields. */
const delivery = {
  replyTo: id.optional().describe('Message in the same chat to answer'),
  topicId: id.optional().describe('Forum topic, from listTopics'),
  silent: z.boolean().default(false).describe('Deliver without a sound'),
  scheduleAt: time.optional().describe('Send later; the result is a scheduled message'),
};
const caption = { caption: z.string().optional(), parseMode };
/** Every operation that returns messages takes this field. */
const raw = {
  raw: z
    .boolean()
    .default(false)
    .describe("Add Telegram's own object to each message. It is long"),
};
const messageKind = z.enum([
  'photo',
  'video',
  'document',
  'voice',
  'audio',
  'link',
  'poll',
  'pinned',
]);

export const messageInputs = operationInputs({
  getMessages: base.extend({ messageIds, ...raw }),
  iterMessages: base
    .extend({
      limit: id.max(100).default(20),
      offsetId: z
        .number()
        .int()
        .nonnegative()
        .default(0)
        .describe('Continue toward older messages'),
      afterId: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Read forward from this message'),
      search: z.string().optional(),
      from: channel.optional().describe('Only messages of this sender'),
      since: time.optional().describe('Only messages from this time on'),
      until: time.optional().describe('Only messages before this time'),
      kind: messageKind.optional(),
      topicId: id.optional().describe('Forum topic, from listTopics'),
      commentsOf: id.optional().describe('Comments under this channel post'),
      ...raw,
    })
    .refine(
      (p) => p.afterId === undefined || (p.offsetId === 0 && !p.since && !p.until),
      'afterId cannot be combined with offsetId, since or until',
    )
    .refine(
      (p) =>
        p.commentsOf === undefined ||
        (p.search === undefined &&
          p.from === undefined &&
          p.kind === undefined &&
          p.topicId === undefined),
      'commentsOf cannot be combined with search, from, kind or topicId',
    ),
  searchGlobal: z.strictObject({
    query: z.string().min(1),
    limit: id.max(100).default(20),
    ...raw,
  }),
  waitForMessage: z.strictObject({
    channel,
    from: channel.optional().describe('Only messages of this sender'),
    contains: z.string().min(1).optional().describe('Case-insensitive text'),
    afterId: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Also accept a message that arrived after this one, before the wait began. Up to 1,000 later messages are checked',
      ),
    timeoutSeconds: id.max(60).default(25),
    ...raw,
  }),
  getButtons: base.extend({ messageId: id }),
  listScheduled: base.extend(raw),
  sendMessage: base
    .extend({
      message: z.string().min(1),
      parseMode,
      ...delivery,
      linkPreview: z.boolean().default(true),
      commentOn: id
        .optional()
        .describe(
          'Channel post to comment on. The comment gets its ID in the discussion group, see chatId of the result',
        ),
    })
    .refine(
      (p) =>
        p.commentOn === undefined || (p.replyTo === undefined && p.topicId === undefined),
      'commentOn cannot be combined with replyTo or topicId',
    ),
  sendMessages: z
    .strictObject({
      channels: z
        .array(channel)
        .min(1)
        .max(50)
        .optional()
        .describe('Recipients (1..50) that all get the same shared message'),
      items: z
        .array(
          z.strictObject({
            channel,
            message: z
              .string()
              .min(1)
              .optional()
              .describe('Text for this recipient; omit to use the shared message'),
            parseMode,
            ...delivery,
            linkPreview: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(50)
        .optional()
        .describe(
          'Per-recipient messages (1..50). Omit item.message to use the shared message',
        ),
      message: z
        .string()
        .min(1)
        .optional()
        .describe('Shared text sent to every recipient without its own message'),
      parseMode,
      silent: z.boolean().default(false).describe('Deliver without a sound'),
      scheduleAt: time
        .optional()
        .describe('Send later; each result is a scheduled message'),
      linkPreview: z.boolean().default(true),
    })
    .refine(
      (p) => (p.channels !== undefined) !== (p.items !== undefined),
      'provide either channels or items, not both',
    )
    .refine(
      (p) => p.channels === undefined || p.message !== undefined,
      'message is required when using channels',
    )
    .refine(
      (p) =>
        p.items === undefined ||
        p.items.every((item) => item.message !== undefined || p.message !== undefined),
      'each item needs its own message or a shared message',
    ),
  editMessage: base
    .extend({
      messageId: id,
      text: z.string().optional(),
      file: dir.optional(),
      parseMode,
    })
    .refine(
      (p) => p.text !== undefined || p.file !== undefined,
      'text or file is required',
    ),
  deleteMessages: base.extend({
    messageIds: messageIds.max(50),
    confirm,
    revoke: z.boolean().default(true),
  }),
  deleteScheduled: base.extend({ messageIds: messageIds.max(50), confirm }),
  sendFile: base.extend({
    file: dir,
    ...caption,
    ...delivery,
    as: z.enum(['auto', 'document', 'voice', 'videoNote']).default('auto'),
  }),
  sendAlbum: base.extend({ files: z.array(dir).min(1).max(10), ...caption, ...delivery }),
  sendPoll: base
    .extend({
      question: z.string().trim().min(1).max(300),
      options: z.array(z.string().trim().min(1).max(100)).min(2).max(12),
      multipleChoice: z.boolean().default(false),
      anonymous: z.boolean().default(true),
      correctOption: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Makes a quiz; counts from zero'),
      ...delivery,
    })
    .refine(
      (p) => p.correctOption === undefined || p.correctOption < p.options.length,
      'correctOption is out of range',
    )
    .refine(
      (p) => p.correctOption === undefined || !p.multipleChoice,
      'a quiz has one answer',
    ),
  saveDraft: base.extend({
    message: z.string().describe('Empty text removes the draft'),
    parseMode,
    replyTo: id.optional(),
  }),
  forwardMessages: z.strictObject({
    from: channel,
    to: channel,
    messageIds: messageIds.max(50),
    confirm,
    dropAuthor: z.boolean().default(false),
    dropMediaCaptions: z.boolean().default(false),
  }),
  copyChannel: z.strictObject({
    from: channel,
    to: channel,
    confirm,
    limit: z.number().int().nonnegative().default(0),
  }),
  react: base.extend({
    messageId: id,
    emoji: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .nullable()
      .describe('null removes the reaction'),
  }),
  pinMessage: base.extend({ messageId: id, pinned: z.boolean().default(true) }),
  markRead: base
    .extend({
      untilId: id.optional().describe('Leave newer messages unread'),
      topicId: id.optional(),
    })
    .refine(
      (p) => p.topicId === undefined || p.untilId !== undefined,
      'topicId requires untilId',
    ),
  clickButton: base
    .extend({
      messageId: id,
      fingerprint: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      text: z.string().optional(),
      row: z.number().int().nonnegative().optional(),
      col: z.number().int().nonnegative().optional(),
      index: z.number().int().nonnegative().optional(),
    })
    .refine(
      (p) => (p.row === undefined) === (p.col === undefined),
      'row and col must be supplied together',
    )
    .refine(
      (p) =>
        [p.text !== undefined, p.row !== undefined, p.index !== undefined].filter(Boolean)
          .length === 1,
      'choose exactly one button selector',
    ),
});

const messagePeer = z.object({
  id: z.string(),
  name: z.string().nullable().describe('null when Telegram did not send it'),
  username: z.string().nullable(),
  kind: z.enum(['person', 'bot', 'group', 'channel']).nullable(),
});
const messageAuthor = messagePeer.extend({
  signature: z
    .string()
    .optional()
    .describe('Name under a channel post, or the title of an anonymous administrator'),
});

export const messageSchema = z.object({
  id,
  date: z.iso.datetime(),
  author: messageAuthor.describe(
    'Who sent it. A channel post and an anonymous administrator write as the chat itself',
  ),
  topic: z
    .object({ id, title: z.string().nullable() })
    .nullable()
    .describe('Forum topic. Pass its id as topicId'),
  replyTo: z
    .object({
      messageId: id,
      chatId: z.string().optional().describe('Set when the message is in another chat'),
      author: messageAuthor
        .nullable()
        .describe('null when the answered message cannot be read'),
    })
    .nullable()
    .describe('The message that this one answers'),
  forwardedFrom: messagePeer
    .extend({ id: z.string().nullable() })
    .nullable()
    .describe('Who wrote a forwarded message first. The id is null for a hidden account'),
  action: z
    .string()
    .nullable()
    .describe('What happened, for a service message such as chatAddUser'),
  text: z.string(),
  hasMedia: z.boolean(),
  mediaType: mediaSchema.shape.kind.nullable(),
  views: z.number().int().nonnegative().nullish(),
  forwards: z.number().int().nonnegative().nullish(),
  replies: z.number().int().nonnegative().nullish(),
  groupedId: z.string().nullable(),
  editDate: z.iso.datetime().optional(),
  entities: z.array(z.json()),
  reactions: z.json(),
  raw: z.record(z.string(), z.json()).optional().describe('Set when raw was asked for'),
  observedAt: z.iso.datetime(),
});
const scheduledFor = z.iso
  .datetime()
  .optional()
  .describe(
    'Set for a scheduled message: its ID belongs to listScheduled, not to the chat history',
  );
const sent = messageResult.extend({ scheduledFor });
const sentFiles = z.object({ ok, messageIds, scheduledFor });

export const messageOutputs = {
  getMessages: z.object({ ok, messages: z.array(messageSchema) }),
  iterMessages: z.object({
    ok,
    messages: z.array(messageSchema),
    nextOffsetId: id
      .nullable()
      .describe(
        'Pass it as offsetId to read older messages. null means that none are left',
      ),
    nextAfterId: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Continue forward from here; set when afterId was used'),
    observedAt: z.iso.datetime(),
  }),
  searchGlobal: z.object({
    ok,
    query: z.string(),
    total: z.number().int(),
    returned: z.number().int(),
    messages: z.array(
      messageSchema.extend({ chat: messagePeer.describe('Where the message is') }),
    ),
  }),
  waitForMessage: z.object({
    ok,
    message: messageSchema.nullable().describe('null when the wait ended first'),
  }),
  getButtons: z.object({
    ok,
    messageId: id,
    text: z.string(),
    buttons: z.array(z.array(telegramButton)),
  }),
  listScheduled: z.object({ ok, messages: z.array(messageSchema) }),
  sendMessage: sent.extend({
    chatId: z
      .string()
      .optional()
      .describe('Set for a comment: the discussion group that has this message'),
  }),
  sendMessages: z.object({
    ok: z.boolean(),
    sent: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    results: z.array(
      z.object({
        channel: z.string(),
        title: z.string(),
        username: z.string().nullable(),
        status: z.enum(['sent', 'failed']),
        messageId: id.optional(),
        scheduledFor,
        code: z.string().optional(),
        error: z.string().optional(),
      }),
    ),
  }),
  editMessage: messageResult,
  deleteMessages: z.object({ ok, deleted: messageIds }),
  deleteScheduled: z.object({ ok, deleted: messageIds }),
  sendFile: sentFiles,
  sendAlbum: sentFiles,
  sendPoll: sent,
  saveDraft: z.object({ ok }),
  forwardMessages: z.object({
    ok,
    forwarded: messageIds,
    dropAuthor: z.boolean(),
  }),
  copyChannel: z.object({
    ok,
    total: z.number().int(),
    forwarded: z.number().int(),
  }),
  react: messageResult,
  pinMessage: messageResult,
  markRead: z.object({ ok }),
  clickButton: z.object({ ok, messageId: id, result: z.json() }),
};
