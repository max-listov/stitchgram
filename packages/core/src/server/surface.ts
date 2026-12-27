import { accountHeader, clientOriginHeader } from '@stitchgram/shared';
import type { HandlerConfig, ServiceDef } from 'stitchkit/server';
import { createMcpHandler, createMcpHttpRoute } from 'stitchkit/tools/mcp';
import { opensForKeys } from '../access/key-guard';
import type { Principal } from '../access/principal';
import { requestedAccounts } from '../accounts/router';
import { activityFeed } from '../activity/feed';
import {
  type ActivityJournal,
  type CallOrigin,
  originFromRequest,
} from '../activity/journal';
import type { activityService } from '../activity/service';
import type { ActivityStore } from '../activity/store';
import { instructions } from '../core/instructions';
import { stitchGramVersion } from '../core/version';
import type { AppWindow } from '../window/window';
import { principalPolicy, type ScopedKeys } from './principal';

interface McpCaller {
  principal: Principal;
  origin: CallOrigin;
  accounts: string[];
}
interface ChatKeySurface {
  keys: ServiceDef;
  key: ServiceDef;
  /** Whether the key can write at all. A read-only key does not see the other tools. */
  writes(keyId: string): boolean;
}

export function telegramSurface(
  service: ServiceDef,
  token: string,
  /** The state behind GET /. Only the operator learns which accounts exist. */
  snapshot: (operator: boolean) => Record<string, unknown>,
  /** Scoped keys and the services that belong to them. */
  scoped?: {
    testAdmin: ServiceDef;
    test: ServiceDef;
    chats?: ChatKeySurface;
    resolve: ScopedKeys;
  },
  activity?: {
    journal: ActivityJournal;
    store: Pick<ActivityStore, 'listen'>;
    source: Pick<
      ReturnType<typeof activityService>,
      'service' | 'snapshot' | 'connectionState'
    >;
    recipients: ServiceDef;
    /** Reaches the app of this Mac. */
    window: Pick<AppWindow, 'service' | 'close'>;
  },
) {
  const policy = principalPolicy(token, scoped?.resolve);
  const recorded = (services: readonly (ServiceDef | undefined)[]) =>
    services
      .filter((item) => item !== undefined)
      .map((item) => activity?.journal.record(item) ?? item);
  const chats = scoped?.chats;
  const [account] = recorded([service]);
  if (!account) throw new Error('The account service is missing');
  const operator = [
    account,
    ...recorded([scoped?.testAdmin, chats?.keys, activity?.recipients]),
  ];
  const bot = recorded([scoped?.test]);
  const holder = recorded([chats?.key]);
  const operatorApprovals: ServiceDef[] = holder.map((keyService) => ({
    ...keyService,
    methods: Object.fromEntries(
      Object.entries(keyService.methods).filter(
        ([name]) => name === 'approval' || name === 'withdraw',
      ),
    ),
  }));
  const forKeys = (writes: boolean): ServiceDef => ({
    ...account,
    methods: Object.fromEntries(
      Object.entries(account.methods).filter(([name]) => opensForKeys(name, writes)),
    ),
  });
  const services = [...operator, ...bot, ...holder];
  const authorize = activity?.journal.authorize(policy.authorize) ?? policy.authorize;
  const feed =
    activity &&
    activityFeed({
      snapshot: activity.source.snapshot,
      listen: (listener) => activity.store.listen(listener),
      state: activity.source.connectionState,
    });
  const mcp = createMcpHandler({
    serverInfo: { name: 'stitchgram', version: stitchGramVersion },
    // Each kind of key lists only the tools that it can call. The server checks every call again.
    surfaces: {
      operator: { services: [...operator, ...operatorApprovals] },
      bot: { services: bot },
      reader: { services: [forKeys(false), ...holder] },
      writer: { services: [forKeys(true), ...holder] },
    },
    selectSurface({ principal }: McpCaller) {
      if (principal.kind !== 'chats') return principal.kind;
      return chats?.writes(principal.keyId) ? 'writer' : 'reader';
    },
    auth(request): McpCaller | null {
      const principal = policy.resolve(request);
      return (
        principal && {
          principal,
          origin: originFromRequest(request),
          accounts: requestedAccounts(request),
        }
      );
    },
    context: ({ principal, origin, accounts }: McpCaller) => ({
      principal,
      origin,
      accounts,
    }),
    access: { gate: { beforeHandle: authorize } },
    instructions,
  });
  const config: HandlerConfig = {
    services:
      activity && feed
        ? [...services, activity.source.service, feed.service, activity.window.service]
        : services,
    maxJsonBodyBytes: 1024 * 1024,
    cors: {
      origin: '*',
      headers: `Content-Type,Authorization,X-Api-Token,${clientOriginHeader},${accountHeader}`,
    },
    hooks: { authorize, ...(activity ? { onError: activity.journal.onError } : {}) },
    rawRoutes: [
      createMcpHttpRoute({ path: '/mcp', handler: mcp }),
      {
        method: 'GET',
        path: '/',
        handler: (req) => {
          const principal = policy.resolve(req);
          if (!principal)
            return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 });
          if (principal.kind === 'chats')
            return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
          return Response.json({
            ok: true,
            version: stitchGramVersion,
            auth: 'bearer',
            endpoints: Object.keys(service.methods).map((n) => `POST /${n}`),
            ...snapshot(principal.kind === 'operator'),
          });
        },
      },
    ],
  };
  return {
    config,
    /** Live connections do not finish on their own and would delay a clean stop. */
    disconnect() {
      feed?.close();
      activity?.window.close();
    },
    close: () => mcp.close(),
  };
}
