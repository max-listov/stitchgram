import { z } from 'zod';
import { base, channel, confirm, dir, id, ok, operationInputs, time } from './common';

const limit = id.max(100).default(30);
const chatKind = z.enum(['person', 'bot', 'group', 'channel']);
const adminRight = z.enum([
  'changeInfo',
  'postMessages',
  'editMessages',
  'deleteMessages',
  'banUsers',
  'inviteUsers',
  'pinMessages',
  'manageTopics',
  'manageCall',
  'addAdmins',
]);

export const chatInputs = operationInputs({
  getMe: z.strictObject({}),
  getChat: base,
  findChats: z.strictObject({ query: z.string().trim().min(1), limit }),
  iterDialogs: z.strictObject({
    limit,
    archived: z.boolean().optional().describe('Only the archive, or only the main list'),
  }),
  unreadDialogs: z.strictObject({
    limit: id.max(100).default(100),
    personalOnly: z.boolean().default(true),
  }),
  listContacts: z.strictObject({
    search: z.string().trim().min(1).optional(),
    limit: id.max(500).default(100),
  }),
  listMembers: base.extend({
    search: z.string().trim().min(1).optional(),
    role: z.enum(['all', 'admins', 'bots', 'banned']).default('all'),
    offset: z.number().int().nonnegative().default(0),
    limit: id.max(200).default(50),
  }),
  listTopics: base.extend({ search: z.string().trim().min(1).optional(), limit }),
  createChat: z.strictObject({
    title: z.string().trim().min(1).max(128),
    about: z.string().max(255).default(''),
    kind: z.enum(['channel', 'group']),
  }),
  updateChat: base
    .extend({
      title: z.string().trim().min(1).max(128).optional(),
      about: z.string().max(255).optional(),
      slowModeSeconds: z
        .union([0, 10, 30, 60, 300, 900, 3600].map((n) => z.literal(n)))
        .optional(),
    })
    .refine(
      (p) =>
        [p.title, p.about, p.slowModeSeconds].filter((value) => value !== undefined)
          .length === 1,
      'change one field at a time',
    ),
  setChatPhoto: base.extend({ file: dir }),
  updateDialog: base
    .extend({
      archived: z.boolean().optional(),
      pinned: z.boolean().optional(),
      mutedUntil: time.nullable().optional().describe('null turns notifications on'),
    })
    .refine(
      (p) =>
        [p.archived, p.pinned, p.mutedUntil].filter((value) => value !== undefined)
          .length === 1,
      'change one field at a time',
    ),
  joinChat: z
    .strictObject({
      channel: channel.optional(),
      invite: z.string().trim().min(1).optional(),
    })
    .refine(
      (p) => (p.channel === undefined) !== (p.invite === undefined),
      'choose channel or invite',
    ),
  leaveChat: base.extend({ confirm }),
  setMember: base
    .extend({
      user: channel,
      action: z.enum(['add', 'remove', 'ban', 'unban', 'promote', 'demote']),
      rights: z.array(adminRight).min(1).optional().describe('Required to promote'),
      rank: z
        .string()
        .trim()
        .max(16)
        .optional()
        .describe("Label next to an administrator's name"),
      confirm,
    })
    .refine(
      (p) => (p.action === 'promote') === (p.rights !== undefined),
      'rights belong to promote',
    )
    .refine(
      (p) => p.rank === undefined || p.action === 'promote',
      'rank belongs to promote',
    ),
  createInviteLink: base
    .extend({
      title: z.string().trim().min(1).max(32).optional(),
      expiresAt: time.optional(),
      usageLimit: id.max(99_999).optional(),
      approval: z
        .boolean()
        .default(false)
        .describe('An administrator admits each person'),
      confirm,
    })
    .refine(
      (p) => !p.approval || p.usageLimit === undefined,
      'approval cannot be combined with usageLimit',
    ),
  downloadProfilePhoto: base.extend({ file: dir }),
});

const person = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string().nullable(),
  bot: z.boolean(),
});
export const chatOutputs = {
  getMe: person.extend({ ok, premium: z.boolean() }),
  getChat: z.object({
    ok,
    id: z.string(),
    kind: chatKind,
    title: z.string(),
    username: z.string().nullable(),
    about: z.string(),
    members: z.number().int().nonnegative().nullable(),
    forum: z.boolean(),
    linkedChatId: z
      .string()
      .nullable()
      .describe('Discussion group of a channel, or the reverse'),
    pinnedMessageId: id.nullable(),
  }),
  findChats: z.object({
    ok,
    chats: z.array(
      z.object({
        id: z.string(),
        kind: chatKind,
        title: z.string(),
        username: z.string().nullable(),
        known: z.boolean().describe('The account already has this chat or contact'),
        exact: z
          .boolean()
          .describe(
            'The name or username has every word of the query, also in the other alphabet. false means only a similar name: make sure that it is the right chat',
          ),
      }),
    ),
  }),
  iterDialogs: z.object({
    ok,
    dialogs: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        isChannel: z.boolean(),
        isGroup: z.boolean(),
      }),
    ),
  }),
  unreadDialogs: z.object({
    ok,
    dialogs: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        kind: z.enum(['private', 'group', 'channel']),
        unread: z.number().int().nonnegative(),
      }),
    ),
  }),
  listContacts: z.object({
    ok,
    total: z.number().int().nonnegative(),
    contacts: z.array(person),
  }),
  listMembers: z.object({
    ok,
    total: z.number().int().nonnegative().nullable(),
    members: z.array(
      person.extend({ role: z.enum(['owner', 'admin', 'member', 'banned']) }),
    ),
    nextOffset: z.number().int().nonnegative().nullable(),
  }),
  listTopics: z.object({
    ok,
    total: z.number().int().nonnegative(),
    topics: z.array(
      z.object({
        id,
        title: z.string(),
        closed: z.boolean(),
        pinned: z.boolean(),
        unread: z.number().int().nonnegative(),
      }),
    ),
  }),
  createChat: z.object({ ok, title: z.string(), channelId: z.string().nullable() }),
  updateChat: z.object({ ok, channel: z.string() }),
  setChatPhoto: z.object({ ok, channel: z.string(), file: z.string() }),
  updateDialog: z.object({ ok, channel: z.string() }),
  joinChat: z.object({
    ok,
    status: z.enum(['joined', 'requested']),
    channelId: z.string().nullable(),
  }),
  leaveChat: z.object({ ok, channel: z.string() }),
  setMember: z.object({
    ok,
    channel: z.string(),
    user: z.string(),
    applied: z
      .boolean()
      .describe("false when the person's privacy settings refused the invitation"),
  }),
  createInviteLink: z.object({ ok, link: z.string() }),
  downloadProfilePhoto: z.object({ ok, file: z.string() }),
};
