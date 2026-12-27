import type { TelegramOperation, telegramInputs } from '@stitchgram/shared';
import type { z } from 'zod';

type Input<K extends TelegramOperation> = z.output<(typeof telegramInputs)[K]>;
type FieldOf<K extends TelegramOperation> = keyof Input<K> & string;
interface KeyRule<K extends TelegramOperation> {
  /** Fields that name a chat. Each one must be a chat of the key. */
  chats: readonly FieldOf<K>[];
  /** Fields that lead outside those chats or to files on the service's computer. */
  closed?: readonly FieldOf<K>[];
  /** The chat where people see the result. The account's recipient list applies to it. */
  reaches?: FieldOf<K>;
  /** The chat that already has the messages named by `messageId` or `messageIds`. */
  touches?: FieldOf<K>;
  /** The IDs belong to the list of scheduled messages and not to the history. */
  scheduled?: true;
  /** Sends a batch of 1..N messages under a single owner approval. */
  batch?: true;
}

/**
 * What a key for chosen chats can do. A key reads and writes messages. It does not manage chats,
 * search the account, use the service's files or call other Telegram methods.
 * The compiler asks for a line here for every new operation.
 */
export const keyRules: { readonly [K in TelegramOperation]: KeyRule<K> | 'closed' } = {
  getMe: { chats: [] },
  getChat: { chats: ['channel'] },
  iterDialogs: { chats: [] },
  unreadDialogs: { chats: [] },
  listMembers: { chats: ['channel'] },
  listTopics: { chats: ['channel'] },
  getMessages: { chats: ['channel'] },
  // Comments are messages of the discussion group. A sender's name would search the whole account.
  iterMessages: { chats: ['channel'], closed: ['from', 'commentsOf'] },
  waitForMessage: { chats: ['channel'], closed: ['from'] },
  getButtons: { chats: ['channel'] },
  listScheduled: { chats: ['channel'] },
  sendMessage: { chats: ['channel'], closed: ['commentOn'], reaches: 'channel' },
  sendMessages: { chats: [], batch: true },
  sendPoll: { chats: ['channel'], reaches: 'channel' },
  editMessage: {
    chats: ['channel'],
    closed: ['file'],
    reaches: 'channel',
    touches: 'channel',
  },
  deleteMessages: { chats: ['channel'], touches: 'channel' },
  deleteScheduled: { chats: ['channel'], touches: 'channel', scheduled: true },
  saveDraft: { chats: ['channel'] },
  forwardMessages: { chats: ['from', 'to'], reaches: 'to', touches: 'from' },
  react: { chats: ['channel'], reaches: 'channel', touches: 'channel' },
  pinMessage: { chats: ['channel'], reaches: 'channel', touches: 'channel' },
  markRead: { chats: ['channel'] },
  clickButton: { chats: ['channel'], reaches: 'channel', touches: 'channel' },
  searchGlobal: 'closed',
  findChats: 'closed',
  listContacts: 'closed',
  createChat: 'closed',
  updateChat: 'closed',
  setChatPhoto: 'closed',
  updateDialog: 'closed',
  joinChat: 'closed',
  leaveChat: 'closed',
  setMember: 'closed',
  createInviteLink: 'closed',
  downloadProfilePhoto: 'closed',
  sendFile: 'closed',
  sendAlbum: 'closed',
  copyChannel: 'closed',
  eventsStatus: 'closed',
  eventsFlush: 'closed',
  sendFolder: 'closed',
  editFolder: 'closed',
  saveHistory: 'closed',
  downloadMedia: 'closed',
  transcribeMessages: 'closed',
  savePost: 'closed',
  syncMeta: 'closed',
  scrapeChannel: 'closed',
  archiveChannel: 'closed',
  refreshArchive: 'closed',
  verifyArchive: 'closed',
  archiveComments: 'closed',
  transcribeArchive: 'closed',
  readApi: 'closed',
  callApi: 'closed',
};
