import {
  type ChatKeyChat,
  keyContract,
  keysContract,
  OPERATOR_APPROVAL_KEY,
} from '@stitchgram/shared';
import type { RuntimeContext } from 'stitchkit/contract';
import { AppError, implement, type ServiceDef } from 'stitchkit/server';
import type { CallOrigin } from '../activity/journal';
import { bareName, type KnownPeer, type KnownPeers } from '../activity/peers';
import type { OperationRunner } from '../service/invoke';
import { SERVICE_CHAT } from '../telegram/service-chat';
import { runApproved } from './key-guard';
import type { ChatKeyStore } from './key-store';
import { type fromOwnerApp, requireOwnerApp } from './owner-app';
import { principalOf } from './principal';

export interface KeysSource {
  store: ChatKeyStore;
  accountId: string;
  peers: Pick<KnownPeers, 'get' | 'id'>;
  findUsername(username: string): Promise<KnownPeer | null>;
  /** Finds a chat that is not in the account's list by its ID. */
  findId(id: string): Promise<KnownPeer | null>;
  /** Runs one account operation on the account of the approval and records it in the journal. */
  call(
    operation: string,
    ctx: RuntimeContext,
    accountId: string | null,
  ): Promise<unknown>;
  wait: OperationRunner;
  trusted?: typeof fromOwnerApp;
}

/** Decisions that this service makes itself after it has heard the owner. No request can say that about itself. */
const heard = new WeakSet<RuntimeContext>();
/** The call of `keys.decide` for a decision that did not come from the app. */
export function heardDecision(
  input: { id: string; allow: boolean },
  process: NonNullable<CallOrigin['process']> | null,
): RuntimeContext {
  const origin: CallOrigin = { client: null, peer: null, process };
  const ctx: RuntimeContext = {
    params: undefined,
    input,
    source: 'http',
    principal: { kind: 'operator' },
    origin,
  };
  heard.add(ctx);
  return ctx;
}

/** `keys` belongs to the owner, `key` to whoever holds one. */
export function keyServices(source: KeysSource): { keys: ServiceDef; key: ServiceDef } {
  const { store, peers } = source;
  async function describe(value: string | number): Promise<ChatKeyChat> {
    const known = peers.id(String(value));
    const id = known === 'me' ? source.accountId : known;
    const peer =
      id === null
        ? await source.findUsername(bareName(String(value)))
        : (peers.get(id) ?? (await source.findId(id)));
    if (!peer)
      throw new AppError('CHAT_UNKNOWN', {
        message: 'The account cannot find one of these chats.',
        status: 404,
        retryable: false,
      });
    if (peer.id === SERVICE_CHAT)
      throw new AppError('KEY_CHAT_CLOSED', {
        message: "Telegram's service chat has sign-in codes. No key can open it.",
        status: 403,
        retryable: false,
      });
    return { id: peer.id, title: peer.title, username: peer.username };
  }
  async function chatsOf(
    values: readonly (string | number)[] | null,
  ): Promise<ChatKeyChat[] | null> {
    if (!values) return null;
    const chats = new Map<string, ChatKeyChat>();
    for (const value of values) {
      const chat = await describe(value);
      chats.set(chat.id, chat);
    }
    return [...chats.values()];
  }
  const holder = (ctx: RuntimeContext) => {
    const principal = principalOf(ctx);
    if (principal?.kind !== 'chats')
      throw new AppError('FORBIDDEN', {
        message: 'This operation needs a key for chosen chats.',
        status: 403,
      });
    return principal.keyId;
  };
  const approver = (ctx: RuntimeContext) => {
    const principal = principalOf(ctx);
    if (principal?.kind === 'chats') return principal.keyId;
    if (principal?.kind === 'operator') return OPERATOR_APPROVAL_KEY;
    throw new AppError('FORBIDDEN', {
      message: 'This operation needs an account or chat key.',
      status: 403,
    });
  };

  return {
    keys: implement(keysContract, {
      list: () => store.list(),
      issue: async ({ input: { chats, ...rest } }) =>
        store.issue({ ...rest, chats: await chatsOf(chats) }, source.accountId),
      update: async ({ input: { chats, ...rest } }) => {
        // The names would be looked up in this account and saved for the other one.
        if (chats && store.get(rest.id).account !== source.accountId)
          throw new AppError('ACCOUNT_CONFLICT', {
            message:
              'This key belongs to another account. Name that account in the call.',
            status: 409,
            retryable: false,
          });
        return store.update({
          ...rest,
          ...(chats === undefined ? {} : { chats: await chatsOf(chats) }),
        });
      },
      revoke: ({ input }) => {
        store.revoke(input.id);
        return { ok: true };
      },
      approvals: ({ input }) => store.approvals(input.decided),
      decide: async (ctx) => {
        const { input, req } = ctx;
        // Every agent can hold the operator key. On a Mac the owner proves the decision with the installed app.
        if (process.platform === 'darwin' && !heard.has(ctx))
          await requireOwnerApp(req, source.trusted);
        return input.allow
          ? runApproved(store, input.id, source.call)
          : store.decide(input.id, false).approval;
      },
    }),
    key: implement(keyContract, {
      status: (ctx) => store.current(holder(ctx)),
      approval: async (ctx) => {
        const keyId = approver(ctx);
        const { id, waitSeconds } = ctx.input;
        const open = () => ['waiting', 'running'].includes(store.own(keyId, id).state);
        if (keyId !== OPERATOR_APPROVAL_KEY) store.current(keyId);
        if (waitSeconds > 0 && open())
          await source.wait(
            (signal) => decision(store, open, waitSeconds * 1000, signal),
            ctx.signal ?? ctx.req?.signal,
          );
        return store.own(keyId, id);
      },
      withdraw: (ctx) => {
        store.withdraw(approver(ctx), ctx.input.id);
        return { ok: true };
      },
    }),
  };
}

/** Ends when the request is decided and finished, when the time is over or when the call is cancelled. */
async function decision(
  store: ChatKeyStore,
  open: () => boolean,
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const unlisten = store.listen(() => {
    if (!open()) resolve();
  });
  const timer = setTimeout(resolve, ms);
  const stop = () => resolve();
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (open() && !signal.aborted) await promise;
    signal.throwIfAborted();
  } finally {
    unlisten();
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
