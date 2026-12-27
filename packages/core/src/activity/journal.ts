import {
  type ActivityEntry,
  activityContract,
  activityLiveContract,
  type ChatKey,
  type ClientOrigin,
  clientOriginHeader,
  decodeClientOrigin,
  keyContract,
  type testGrant,
  windowContract,
} from '@stitchgram/shared';
import { AppError, type RuntimeContext } from 'stitchkit/contract';
import {
  defineRequestIngress,
  type FetchComposition,
  type LifecycleHooks,
  type LoopbackConnection,
  type OperationIdentity,
  type ServiceDef,
} from 'stitchkit/server';
import { z } from 'zod';
import { principalOf } from '../access/principal';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { describeCall, failureOf, resultOf } from './classify';
import { isLoopback } from './identity';
import type { KnownPeers } from './peers';
import { callerProcess } from './process';
import type { ActivityFinish, ActivityStart, ActivityStore } from './store';

const log = createLogger('stitchgram:activity');
const connection = defineRequestIngress<LoopbackConnection>('activity-connection');

/** What one request says about its sender, kept for calls that arrive through MCP. */
export interface CallOrigin {
  client: ClientOrigin | null;
  /** The other end of the socket, on this computer or elsewhere. */
  peer: LoopbackConnection | null;
  /** The process, when the system has already named it. */
  process?: ActivityEntry['process'];
}
export function originFromRequest(request: Request): CallOrigin {
  return {
    client: decodeClientOrigin(request.headers.get(clientOriginHeader)),
    peer: connection.from({ req: request }) ?? null,
  };
}
const origins = z.custom<CallOrigin>(
  (value) => !!value && typeof value === 'object' && 'client' in value,
);
export function callOriginOf(ctx: RuntimeContext): CallOrigin {
  if (ctx.req) return originFromRequest(ctx.req);
  return origins.safeParse(ctx.origin).data ?? { client: null, peer: null };
}
/** Attaches the socket peer. The Fetch request alone does not carry it. */
export const observeConnection: NonNullable<FetchComposition['wrapFetch']> =
  (next) => (request, server) => {
    const peer = server?.requestIP(request);
    if (peer && server?.port)
      connection.attach(request, {
        address: peer.address,
        port: peer.port,
        serverPort: server.port,
      });
    return next(request, server);
  };

export interface JournalOptions {
  store: ActivityStore;
  /** The account that the call goes to. Null when it names no existing one. */
  account(ctx: RuntimeContext): { name: string; peers: Pick<KnownPeers, 'title'> } | null;
  grant(id: string): z.infer<typeof testGrant>;
  chatKey(id: string): Pick<ChatKey, 'id' | 'name' | 'chats'>;
  identify?: typeof callerProcess;
}

export function activityJournal({
  store,
  account,
  grant,
  chatKey,
  identify = callerProcess,
}: JournalOptions) {
  const recorded = new WeakSet<object>();
  const reported = new WeakSet<object>();
  /** The bot of the grant that an operator changes. The input has only the grant ID. */
  function changedGrant(service: string, input: string | null) {
    if (service !== 'testAdmin' || !input) return null;
    try {
      return grant(input);
    } catch {
      return null;
    }
  }
  /** The name of the key that the owner changes. The input has only its ID. */
  function changedKey(service: string, input: string | null): string | null {
    if (service !== 'keys' || !input) return null;
    try {
      return chatKey(input).name;
    } catch {
      return null;
    }
  }
  function start(
    ctx: RuntimeContext,
    endpoint: Pick<OperationIdentity, 'serviceName' | 'key'>,
    input: unknown,
  ): { entry: ActivityStart; origin: CallOrigin } {
    const origin = callOriginOf(ctx);
    const subject = describeCall(endpoint.serviceName, endpoint.key, input);
    const principal = principalOf(ctx);
    const lease = principal?.kind === 'bot' ? grant(principal.grantId) : null;
    const key = principal?.kind === 'chats' ? chatKey(principal.keyId) : null;
    const bot = lease ?? changedGrant(subject.service, subject.target);
    const target = bot ? (bot.botUsername ?? bot.peer) : subject.target;
    const owner = account(ctx);
    return {
      origin,
      entry: {
        ...subject,
        account: owner?.name ?? null,
        target,
        targetTitle:
          subject.targetTitle ??
          bot?.botName ??
          changedKey(subject.service, subject.target) ??
          owner?.peers.title(target) ??
          // The account has not seen this chat among its dialogs, and the key was made with its name.
          key?.chats?.find(({ id }) => id === target)?.title ??
          null,
        transport: ctx.source === 'mcp' ? 'mcp' : 'http',
        principal: lease ? 'grant' : key ? 'key' : principal ? 'operator' : 'none',
        key: key && { id: key.id, name: key.name },
        grant: lease && {
          id: lease.id,
          subject: lease.subject,
          project: lease.project,
          task: lease.task,
          botName: lease.botName,
        },
        client: origin.client && {
          app: origin.client.app,
          via: origin.client.via,
          version: origin.client.version ?? null,
          host: origin.client.host ?? null,
          user: origin.client.user ?? null,
          harness: origin.client.harness ?? null,
          session: origin.client.session ?? null,
          conversation: origin.client.conversation ?? null,
          cwd: origin.client.cwd ?? null,
        },
        process: origin.process ?? null,
        mcpClient: ctx.mcp?.clientInfo?.name ?? null,
        address: origin.peer?.address ?? null,
      },
    };
  }
  /**
   * A caller that ignores the origin header still leaves its name. The search takes a few
   * milliseconds and runs before the call, while the connection is certainly open.
   */
  function lookUp(id: number, { client, peer }: CallOrigin): void {
    if (client || !peer || !isLoopback(peer.address)) return;
    try {
      const found = identify(peer);
      if (found) store.identify(id, found);
    } catch (error) {
      log.warn('caller process lookup failed', { cause: safeCause(error) });
    }
  }
  /** The Telegram result is already decided, so a journal failure cannot replace it. */
  function finish(id: number, result: ActivityFinish) {
    try {
      store.finish(id, result);
    } catch (error) {
      log.error('activity result was not saved', {
        id,
        outcome: result.outcome,
        code: result.code,
        cause: safeCause(error),
      });
    }
  }
  /** An error without a code is a defect. The caller learns only that, and the log gets its cause once. */
  function unexpected(
    ctx: RuntimeContext,
    error: unknown,
    operation: string | undefined,
  ): AppError | null {
    if (AppError.is(error)) return null;
    if (!error || typeof error !== 'object' || !reported.has(error))
      log.error('call failed unexpectedly', {
        operation,
        account: account(ctx)?.name,
        code: 'INTERNAL_SERVER_ERROR',
        cause: safeCause(error),
      });
    if (error && typeof error === 'object') reported.add(error);
    return new AppError('INTERNAL_SERVER_ERROR', {
      message: 'Internal server error',
      status: 500,
    });
  }
  function refuse(
    ctx: RuntimeContext,
    endpoint: OperationIdentity,
    error: unknown,
    input?: unknown,
  ) {
    if (error && typeof error === 'object') {
      if (recorded.has(error)) return;
      recorded.add(error);
    }
    const { entry, origin } = start(ctx, endpoint, input);
    const { code } = failureOf(error, 'read');
    lookUp(store.refuse(entry, code ?? 'REFUSED'), origin);
  }

  return {
    /** Records every call before it runs. A call that cannot be recorded does not start. */
    record(service: ServiceDef): ServiceDef {
      return {
        ...service,
        methods: Object.fromEntries(
          Object.entries(service.methods).map(([key, method]) => {
            if (!records(method)) return [key, method];
            const handler = {
              ...method,
              async handler(ctx: RuntimeContext) {
                const { entry, origin } = start(ctx, method, ctx.input);
                const id = store.begin(entry);
                lookUp(id, origin);
                try {
                  const value = await method.handler(ctx);
                  finish(id, resultOf(entry.service, entry.operation, value));
                  return value;
                } catch (error) {
                  if (error && typeof error === 'object') recorded.add(error);
                  unexpected(ctx, error, key);
                  finish(id, failureOf(error, entry.kind));
                  throw error;
                }
              },
            };
            return [key, handler];
          }),
        ),
      };
    },
    /** Records a refusal by the access check and keeps the refusal. */
    authorize<T extends OperationIdentity>(
      check: (ctx: RuntimeContext, endpoint: T) => void | Promise<void>,
    ) {
      return async (ctx: RuntimeContext, endpoint: T) => {
        try {
          await check(ctx, endpoint);
        } catch (error) {
          if (records(endpoint)) refuse(ctx, endpoint, error);
          throw error;
        }
      };
    },
    /** Records input rejected before the handler. Without an answer from here the framework prints the whole error. */
    onError: (async (ctx, error, endpoint) => {
      if (endpoint && records(endpoint)) refuse(ctx, endpoint, error, ctx.input);
      const answer = unexpected(ctx, error, endpoint?.key);
      return answer
        ? Response.json(answer.toJSON(), { status: answer.status })
        : undefined;
    }) satisfies NonNullable<LifecycleHooks['onError']>,
  };
}

/** Reading the journal would otherwise bring new records, and those the next read. The two between
 * the service and the app do nothing in Telegram, and a decision has its own record. */
const unrecorded: readonly string[] = [
  activityContract.meta.prefix,
  activityLiveContract.meta.prefix,
  windowContract.meta.prefix,
];
/** A caller asks about its waiting write again and again. The write and the decision have records. */
const isWaiting = ({ serviceName, key }: Recorded) =>
  serviceName === keyContract.meta.prefix && key === 'approval';
type Recorded = Pick<OperationIdentity, 'serviceName' | 'key'>;
function records(endpoint: Recorded): boolean {
  return !unrecorded.includes(endpoint.serviceName) && !isWaiting(endpoint);
}
export type ActivityJournal = ReturnType<typeof activityJournal>;
