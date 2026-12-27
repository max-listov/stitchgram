import {
  type TelegramOperation,
  telegramContract,
  telegramOutputs,
} from '@stitchgram/shared';
import type { RuntimeContext } from 'stitchkit/contract';
import { AppError } from 'stitchkit/contract';
import { implement } from 'stitchkit/server';
import type { TelegramClient } from 'teleproto';
import { z } from 'zod';
import { callTelegramApi } from '../telegram/api-call';
import { requireTelegramConnection } from '../telegram/connection';
import { archiveService } from './archive';
import { chatReadService } from './chat-read';
import { chatWriteService } from './chat-write';
import { contentService } from './content';
import { copyService } from './copy';
import { historyService } from './history';
import { type OperationRunner, operationInvoker } from './invoke';
import { memberService } from './members';
import { messageActionService } from './message-actions';
import { mutationService } from './mutation';
import type {
  OperationInput,
  OperationOutput,
  Operations,
  VisibleChats,
} from './operations';
import { publicationService } from './publication';
import { readService } from './read';
import { sendService } from './send';
import { speechService } from './speech';
import { waitService } from './wait';

/** Set by the check of keys for chosen chats. A caller cannot send it. */
const visible = z.custom<VisibleChats>((value) => typeof value === 'function');
const visibleTo = (ctx: RuntimeContext) => visible.optional().parse(ctx.visible);

type OperationResult<K extends TelegramOperation> = z.output<(typeof telegramOutputs)[K]>;
const outputs: { [K in TelegramOperation]: z.ZodType<OperationResult<K>> } =
  telegramOutputs;

interface EventControls {
  status(): Promise<OperationOutput<'eventsStatus'>>;
  flush(): Promise<OperationOutput<'eventsFlush'>>;
}
export interface TelegramServiceOptions {
  /** The name of the account in the log. */
  account?: string;
  events?: EventControls;
  /** Runs waitForMessage, which holds no Telegram work. Defaults to the operation runner. */
  wait?: OperationRunner;
}

export function telegramService(
  client: TelegramClient,
  run: OperationRunner,
  { account, events, wait = run }: TelegramServiceOptions = {},
) {
  const mutations = mutationService(client);
  const service: Operations = {
    ...readService(client),
    ...chatReadService(client),
    ...waitService(client),
    ...sendService(client),
    ...mutations,
    ...messageActionService(client),
    ...chatWriteService(client),
    ...memberService(client),
    ...copyService(client, mutations.forwardMessages),
    ...publicationService(client),
    ...historyService(client),
    ...speechService(client),
    ...contentService(client),
    ...archiveService(client),
    eventsStatus: async () =>
      (await events?.status()) ?? {
        ok: true,
        enabled: false,
        windowOpen: false,
        acceptFailures: 0,
      },
    async eventsFlush() {
      if (!events)
        throw new AppError('EVENTS_DISABLED', {
          message: 'Event intake is not configured',
          status: 409,
          retryable: false,
        });
      return events.flush();
    },
    readApi: async ({ method, params }) => ({
      ok: true,
      method,
      result: await callTelegramApi(client, 'read', method, params),
    }),
    callApi: async ({ method, params }) => ({
      ok: true,
      method,
      result: await callTelegramApi(client, 'write', method, params),
    }),
  };
  const invoke = operationInvoker(run, {
    account,
    beforeEffect: () => requireTelegramConnection(client),
  });
  const invokeWait = operationInvoker(wait, { account });
  const on =
    <K extends TelegramOperation>(name: K) =>
    (ctx: RuntimeContext & { input: OperationInput<K> }): Promise<OperationResult<K>> =>
      (name === 'waitForMessage' ? invokeWait : invoke)<OperationResult<K>>(
        name,
        outputs[name],
        (signal) => service[name](ctx.input, signal, visibleTo(ctx)),
        ctx.signal ?? ctx.req?.signal,
      );
  return implement(telegramContract, {
    getMessages: on('getMessages'),
    iterMessages: on('iterMessages'),
    searchGlobal: on('searchGlobal'),
    waitForMessage: on('waitForMessage'),
    getButtons: on('getButtons'),
    listScheduled: on('listScheduled'),
    sendMessage: on('sendMessage'),
    sendMessages: on('sendMessages'),
    editMessage: on('editMessage'),
    deleteMessages: on('deleteMessages'),
    deleteScheduled: on('deleteScheduled'),
    sendFile: on('sendFile'),
    sendAlbum: on('sendAlbum'),
    sendPoll: on('sendPoll'),
    saveDraft: on('saveDraft'),
    forwardMessages: on('forwardMessages'),
    copyChannel: on('copyChannel'),
    react: on('react'),
    pinMessage: on('pinMessage'),
    markRead: on('markRead'),
    clickButton: on('clickButton'),
    getMe: on('getMe'),
    getChat: on('getChat'),
    findChats: on('findChats'),
    iterDialogs: on('iterDialogs'),
    unreadDialogs: on('unreadDialogs'),
    listContacts: on('listContacts'),
    listMembers: on('listMembers'),
    listTopics: on('listTopics'),
    createChat: on('createChat'),
    updateChat: on('updateChat'),
    setChatPhoto: on('setChatPhoto'),
    updateDialog: on('updateDialog'),
    joinChat: on('joinChat'),
    leaveChat: on('leaveChat'),
    setMember: on('setMember'),
    createInviteLink: on('createInviteLink'),
    downloadProfilePhoto: on('downloadProfilePhoto'),
    eventsStatus: on('eventsStatus'),
    eventsFlush: on('eventsFlush'),
    sendFolder: on('sendFolder'),
    editFolder: on('editFolder'),
    saveHistory: on('saveHistory'),
    downloadMedia: on('downloadMedia'),
    transcribeMessages: on('transcribeMessages'),
    savePost: on('savePost'),
    syncMeta: on('syncMeta'),
    scrapeChannel: on('scrapeChannel'),
    archiveChannel: on('archiveChannel'),
    refreshArchive: on('refreshArchive'),
    verifyArchive: on('verifyArchive'),
    archiveComments: on('archiveComments'),
    transcribeArchive: on('transcribeArchive'),
    readApi: on('readApi'),
    callApi: on('callApi'),
  });
}
