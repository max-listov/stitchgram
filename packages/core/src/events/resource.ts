import {
  type EnabledEventConfig,
  eventFlushOutput,
  eventStatusOutput,
  MAIN_ACCOUNT,
  type TelegramEvent,
  telegramEventSchema,
} from '@stitchgram/shared';
import {
  type DirectoryInbox,
  defineManagedResource,
  type ManagedResource,
} from 'stitchkit/application';
import { createDirectoryInbox } from 'stitchkit/application/directory-inbox';
import { AppError } from 'stitchkit/contract';
import { Api, type TelegramClient } from 'teleproto';
import { NewMessage, type NewMessageEvent } from 'teleproto/events';
import { serializeMessage } from '../archive/telegram';
import { createLogger } from '../core/logger';
import { externalPath } from '../core/paths';
import { safeCause } from '../core/safe-cause';
import type { OperationRunner } from '../service/invoke';
import { SERVICE_CHAT } from '../telegram/service-chat';
import { createEventSink } from './sink';

const log = createLogger('stitchgram:events');
type TelegramResource = ManagedResource & {
  start(): Promise<{ value: TelegramClient }>;
};

/** Intake, claims, lease renewal and receipts all belong to the published inbox engine. */
export function createTelegramEventResources(options: {
  client: TelegramResource;
  operations: ManagedResource;
  run: OperationRunner;
  config: EnabledEventConfig;
  /** Absent for the main account, whose events keep their keys. */
  account?: string;
  clock?: () => Date;
}) {
  const config = {
    ...options.config,
    directory: externalPath(options.config.directory),
  };
  const clock = options.clock ?? (() => new Date());
  const sink = createEventSink(config);
  const account = options.account ?? MAIN_ACCOUNT;
  let handle: DirectoryInbox<TelegramEvent> | undefined;
  let acceptFailures = 0;
  const inbox = createDirectoryInbox({
    id: 'event-inbox',
    dependsOn: [options.operations],
    directory: config.directory,
    schema: telegramEventSchema,
    clock,
    maxPendingEntries: config.limits.maxPendingEntries,
    maxEntryBytes: config.limits.maxEntryBytes,
    maxAttempts: config.limits.maxAttempts,
    retain: config.limits.retain,
    leaseMs: config.limits.leaseMs,
    pollIntervalMs: config.limits.pollIntervalMs,
    // An entry from before this rule can still wait on the disk. It ends here and is not sent.
    handle: async (delivery) => {
      if (delivery.entry.chatId !== SERVICE_CHAT)
        await options.run((signal) => sink({ ...delivery, signal }), delivery.signal);
    },
    onError: (error) =>
      log.error('event delivery remains unconfirmed', {
        account,
        cause: safeCause(error),
      }),
    onRejected: (rejection) =>
      log.error('event delivery exhausted its policy', {
        account,
        reason: rejection.reason,
      }),
  });
  const windowOpen = () => clock().getTime() < Date.parse(config.until);
  const builder = new NewMessage({ incoming: true });
  let detach: (() => void) | undefined;
  const ingress = defineManagedResource({
    id: 'event-ingress',
    required: false,
    dependsOn: [options.client, inbox],
    start(context) {
      const client = context.use(options.client);
      const intake = context.use(inbox);
      handle = intake;
      const accept = async (event: NewMessageEvent) => {
        if (
          !windowOpen() ||
          event.message.out ||
          String(event.chatId) === SERVICE_CHAT ||
          (config.wakeOn === 'private' && !event.isPrivate)
        )
          return;
        try {
          if (!(event.message instanceof Api.Message) || !event.chatId)
            throw new Error('Incoming message identity is unavailable');
          const chatId = String(event.chatId);
          await intake.accept({
            source: 'telegram:new-message',
            // Two accounts can give one number to different private messages.
            key: [options.account, chatId, event.message.id]
              .filter((part) => part !== undefined)
              .join(':'),
            entry: telegramEventSchema.parse({
              kind: 'new-message',
              ...(options.account ? { account: options.account } : {}),
              chatId,
              messageId: event.message.id,
              isPrivate: event.isPrivate,
              observedAt: clock().toISOString(),
              message: serializeMessage(event.message).raw,
            }),
          });
        } catch (error) {
          acceptFailures++;
          context.reportHealth('degraded');
          log.error('event acceptance refused; reconcile provider history', {
            account,
            acceptFailures,
            cause: safeCause(error),
          });
        }
      };
      client.addEventHandler(accept, builder);
      detach = () => client.removeEventHandler(accept, builder);
    },
    stopAdmission() {
      detach?.();
    },
    close() {
      detach?.();
      handle = undefined;
    },
  });
  function active() {
    if (!handle)
      throw new AppError('EVENTS_NOT_READY', {
        message: 'Event intake is not ready',
        status: 503,
        retryable: false,
      });
    return handle;
  }
  return {
    resources: [inbox, ingress],
    async status() {
      return eventStatusOutput.parse({
        ok: true,
        enabled: true,
        windowOpen: windowOpen(),
        acceptFailures,
        directory: config.directory,
        state: await active().state(),
      });
    },
    async flush() {
      return eventFlushOutput.parse({
        ok: true,
        handled: await active().flush(),
      });
    },
  };
}
