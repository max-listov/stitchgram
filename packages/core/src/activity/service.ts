import {
  ACTIVITY_LIVE_CHANGES,
  ACTIVITY_LIVE_ENTRIES,
  type ActivityAccess,
  type ActivityOverview,
  type ActivitySnapshot,
  activityContract,
} from '@stitchgram/shared';
import { implement } from 'stitchkit/server';
import type { ChatKeyStore } from '../access/key-store';
import { stitchGramVersion } from '../core/version';
import type { WatchConfig } from '../telegram/watch-config';
import { bareName, type KnownPeer, type KnownPeers } from './peers';
import type { ActivityStore } from './store';

export interface ActivitySource {
  store: ActivityStore;
  account: ActivityOverview['account'];
  connection(): ActivityOverview['connection'];
  grants(): ActivityAccess['grants'];
  /** The name of the computer that runs the service. */
  host: string;
  /** Keys for chosen chats and the writes that wait for the owner. */
  keys: Pick<ChatKeyStore, 'list' | 'approvals' | 'waiting'>;
  recipients(): WatchConfig;
  /** The state of every configured account. */
  accounts(): ActivityOverview['accounts'];
  peers: Pick<KnownPeers, 'id' | 'get' | 'add' | 'search'>;
  /** Asks Telegram who has this username. */
  findUsername(username: string): Promise<KnownPeer | null>;
  photo(id: string): Promise<string | null>;
}

export function activityService(source: ActivitySource) {
  const startedAt = Date.now();
  const overview = (): ActivityOverview => ({
    version: stitchGramVersion,
    platform: process.platform,
    host: source.host,
    pid: process.pid,
    startedAt,
    account: source.account,
    accounts: source.accounts(),
    connection: source.connection(),
    day: source.store.day(),
    waitingApprovals: source.keys.waiting(),
    recordedSince: source.store.recordedSince(),
  });
  /** The journal keeps the name that the caller used. One chat can have an ID and a username there. */
  const chatNames = (chat: string) => {
    const id =
      source.peers.id(chat) ??
      source.grants().find(({ botUsername }) => botUsername === bareName(chat))?.peer;
    const usernames = source
      .grants()
      .flatMap(({ peer, botUsername }) =>
        peer === id && botUsername ? [botUsername] : [],
      );
    return [
      ...new Set([
        id ?? bareName(chat),
        bareName(chat),
        source.peers.get(id ?? '')?.username,
        ...usernames,
      ]),
    ].filter((name) => typeof name === 'string');
  };
  /** The chat behind a name in the journal. Null when the account does not know it. */
  function chat(target: string) {
    const known = source.peers.id(target);
    const own = known === 'me' || known === source.account.id;
    const id = own ? source.account.id : known;
    return id === null
      ? null
      : {
          id,
          username: own
            ? source.account.username
            : (source.peers.get(id)?.username ?? null),
          photo: () => source.photo(own ? 'me' : id),
        };
  }
  return {
    chat,
    service: implement(activityContract, {
      list: ({ input: { chat, ...query } }) =>
        source.store.list({ ...query, ...(chat ? { chat: chatNames(chat) } : {}) }),
      overview,
      access: () => {
        const policy = source.recipients();
        return {
          replyGuard: policy.replyGuard,
          recipients: policy.replyAllowlist.map(({ id, note }) => {
            const peer = source.peers.get(String(id));
            return {
              id: String(id),
              title: peer?.title ?? null,
              username: peer?.username ?? null,
              note,
            };
          }),
          grants: source.grants(),
          keys: source.keys.list(),
          approvals: source.keys.approvals(),
          callers: source.store.callers(),
        };
      },
      peers: async ({ input }) => {
        const username = bareName(input.search);
        if (
          input.lookUp &&
          /^[a-z]\w{3,31}$/i.test(username) &&
          source.peers.id(username) === null
        ) {
          const found = await source.findUsername(username);
          if (found) source.peers.add(found);
        }
        return { peers: source.peers.search(input.search, input.kinds) };
      },
      photo: async ({ input }) => ({
        image: (await chat(input.peer)?.photo()) ?? null,
      }),
    }),
    /** Changes with everything in the overview that has no journal record of its own. */
    connectionState: () =>
      JSON.stringify([
        source.connection().state,
        source.keys.waiting(),
        source.accounts().map(({ state, connection }) => [state, connection?.state]),
      ]),
    snapshot: (): ActivitySnapshot => ({
      overview: overview(),
      entries: source.store.list({
        limit: ACTIVITY_LIVE_ENTRIES,
        changesOnly: false,
        problemsOnly: false,
      }).entries,
      changes: source.store.list({
        limit: ACTIVITY_LIVE_CHANGES,
        changesOnly: true,
        problemsOnly: false,
      }).entries,
    }),
  };
}
