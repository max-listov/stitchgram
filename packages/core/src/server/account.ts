import { AppError } from 'stitchkit/contract';
import { type TelegramClient, utils } from 'teleproto';
import { z } from 'zod';
import { guardChatKeys } from '../access/key-guard';
import type { ChatKeyStore } from '../access/key-store';
import { type KeysSource, keyServices } from '../access/keys';
import { recipientsService } from '../access/recipients';
import type { AccountClaim } from '../accounts/claims';
import type { AccountFiles } from '../accounts/config';
import type { RoutedServices } from '../accounts/router';
import { KnownPeers } from '../activity/peers';
import { peerPhotos, telegramPhoto } from '../activity/photos';
import { type ActivitySource, activityService } from '../activity/service';
import { describePeer, findUsername } from '../activity/telegram-peers';
import { createLogger } from '../core/logger';
import { machineName } from '../core/machine';
import { SessionRejected } from '../core/session';
import { readEventConfig } from '../events/config';
import { createTelegramEventResources } from '../events/resource';
import { type OperationRunner, operationInvoker } from '../service/invoke';
import { telegramService } from '../service/telegram';
import { requireOwnMessages } from '../telegram/chat';
import { untilAborted } from '../telegram/client';
import {
  observeTelegramConnection,
  TelegramUnavailableError,
} from '../telegram/connection';
import { peer } from '../telegram/peer';
import { guardRecipients, inspectOutboundPeer } from '../telegram/send-policy';
import { recipientList } from '../telegram/watch-config';
import { testingServices } from '../testing/service';
import type { TestStore } from '../testing/store';

const log = createLogger('stitchgram:account');

/** Everything that belongs to one Telegram account and to no other: session, people, names, events and photos. */
export function telegramAccount(options: {
  files: AccountFiles;
  main: boolean;
  testStore: TestStore;
  claim: AccountClaim;
  journal: Pick<ActivitySource, 'store' | 'accounts'>;
  keys: {
    store: ChatKeyStore;
    /** Runs an approved call through the router and the journal. */
    call: KeysSource['call'];
    trusted?: KeysSource['trusted'];
  };
  createClient: (options: {
    account: string;
    signal?: AbortSignal;
  }) => Promise<TelegramClient>;
}) {
  const { files, testStore, createClient } = options;
  const peers = new KnownPeers();
  const list = recipientList(files.recipientsFile);
  let client: TelegramClient | undefined;
  let profile: ActivitySource['account'] | null = null;
  let events: ReturnType<typeof createTelegramEventResources> | undefined;
  let services: RoutedServices | null = null;
  let activity: ReturnType<typeof activityService> | undefined;

  async function warmUp(connected: TelegramClient) {
    const me = await connected.getMe();
    const id = String(me.id);
    if (!options.claim(`user:${id}`, files.name))
      throw new SessionRejected(
        'SESSION_DUPLICATE',
        `Account ${files.name} is the same Telegram user as another account`,
      );
    profile = {
      id,
      name: [me.firstName, me.lastName].filter(Boolean).join(' '),
      username: me.username ?? null,
    };
    peers.self = id;
    let dialogs = 0;
    for await (const dialog of connected.iterDialogs({})) {
      dialogs++;
      const peer =
        dialog.id === undefined
          ? null
          : describePeer(String(dialog.id), dialog.title, dialog.entity);
      if (peer) peers.add(peer);
    }
    log.info('entity cache warmed', { account: files.name, dialogs });
  }

  return {
    name: files.name,
    peers,
    get id() {
      return profile?.id ?? null;
    },
    get profile() {
      return profile;
    },
    get services() {
      return services;
    },
    /** The journal reads of this account. Present after `open`. */
    get activity() {
      return activity;
    },
    connection: () => (client ? observeTelegramConnection(client) : null),
    async connect(signal?: AbortSignal): Promise<TelegramClient> {
      const connected = await createClient({ account: files.name, signal });
      try {
        guardRecipients(connected, list.load);
        await untilAborted(warmUp(connected), signal);
        client = connected;
        return connected;
      } catch (error) {
        await connected.destroy();
        throw error;
      }
    },
    /** Reads the event settings first: a broken file fails the start and not a message. */
    async eventResources() {
      const config = await readEventConfig(files.eventsFile).catch((error: unknown) => {
        throw new AppError('EVENT_SETTINGS_INVALID', {
          message: `The event settings of ${files.name} cannot be used: ${error instanceof Error ? error.message : error}`,
          status: 500,
          cause: error,
        });
      });
      if (config && !options.claim(`events:${config.directory}`, files.name))
        throw new AppError('EVENT_DIRECTORY_IN_USE', {
          message: `Another account already uses the event directory of ${files.name}`,
          status: 409,
        });
      return (...[connected, operations, run]: EventOwners) => {
        if (!config) return [];
        events = createTelegramEventResources({
          client: connected,
          operations,
          run,
          config,
          ...(options.main ? {} : { account: files.name }),
        });
        return events.resources;
      };
    },
    open(
      connected: TelegramClient,
      run: OperationRunner,
      wait: OperationRunner,
    ): RoutedServices {
      if (!profile)
        throw new AppError('ACCOUNT_NOT_READY', {
          message: 'The account has not connected.',
          status: 503,
        });
      const { id: accountId } = profile;
      const findByName = (username: string) =>
        run(() => findUsername(connected, username));
      const findById = (id: string) =>
        run(async () =>
          describePeer(id, undefined, await connected.getEntity(Number(id))),
        );
      const testing = testingServices(connected, testStore, run);
      activity = activityService({
        host: machineName(),
        ...options.journal,
        account: profile,
        connection: () => observeTelegramConnection(connected),
        grants: () => testStore.overview(),
        recipients: list.load,
        peers,
        keys: options.keys.store,
        findUsername: findByName,
        photo: peerPhotos(telegramPhoto(connected)),
      });
      services = {
        account: guardChatKeys(
          telegramService(connected, run, { account: files.name, events, wait }),
          {
            store: options.keys.store,
            accountId,
            peers,
            findUsername: findByName,
            // Nothing is sent here, so a failure is a refusal or a failed read and never an unconfirmed write.
            inspectRecipient: (id) =>
              operationInvoker(run, { account: files.name })(
                'getChat',
                z.object({
                  id: z.string(),
                  title: z.string(),
                  username: z.string().nullable(),
                  personal: z.boolean(),
                  outsideAllowlist: z.boolean(),
                }),
                async () => {
                  const { entity, personal, outsideAllowlist } =
                    await inspectOutboundPeer(connected, id);
                  const peerId = utils.getPeerId(entity);
                  const described = describePeer(peerId, undefined, entity);
                  if (described) peers.add(described);
                  return {
                    id: described?.id ?? peerId,
                    title: described?.title ?? peerId,
                    username: described?.username ?? null,
                    personal,
                    outsideAllowlist,
                  };
                },
              ),
            checkQuoted: (id, messageIds) =>
              operationInvoker(run, { account: files.name })(
                'getMessages',
                z.void(),
                async () => {
                  const entity = await peer(connected, id);
                  await requireOwnMessages(connected, entity, messageIds);
                },
              ),
          },
        ),
        ...keyServices({
          ...options.keys,
          accountId,
          peers,
          wait,
          findUsername: findByName,
          findId: async (id) => {
            try {
              return await findById(id);
            } catch (error) {
              // The library throws a plain error for an ID that the account has never seen.
              if (error instanceof TelegramUnavailableError) throw error;
              return null;
            }
          },
        }),
        ...testing,
        recipients: recipientsService({
          list,
          peer: async (id) => peers.get(id) ?? findById(id),
        }),
        activity: activity.service,
      };
      return services;
    },
  };
}
type EventOwners = [
  Parameters<typeof createTelegramEventResources>[0]['client'],
  Parameters<typeof createTelegramEventResources>[0]['operations'],
  OperationRunner,
];
