import { accountHeader, MAIN_ACCOUNT } from '@stitchgram/shared';
import type { RuntimeContext } from 'stitchkit/contract';
import { AppError } from 'stitchkit/contract';
import type { ServiceDef } from 'stitchkit/server';
import { z } from 'zod';
import { principalOf } from '../access/principal';

export interface RoutedServices {
  account: ServiceDef;
  testAdmin: ServiceDef;
  test: ServiceDef;
  recipients: ServiceDef;
  keys: ServiceDef;
  key: ServiceDef;
  activity: ServiceDef;
}
export interface RoutedAccount {
  readonly name: string;
  /** The Telegram user ID, once the account has connected. */
  readonly id: string | null;
  /** Absent until the account is ready. */
  readonly services: RoutedServices | null;
}

/** An MCP client that cannot set a header names the account in the address: /mcp?account=work. */
export function requestedAccounts(request: Request): string[] {
  const named = [
    request.headers.get(accountHeader),
    new URL(request.url).searchParams.get('account'),
  ];
  return [...new Set(named.filter((name) => name !== null))];
}

const names = z.array(z.string());

/** The Telegram user that a scoped key belongs to. */
export interface KeyOwners {
  bot(grantId: string): string;
  chats(keyId: string): string;
}

/** Chooses the account of each call. A call never falls back to another account. */
export function accountRouter<T extends RoutedAccount>(
  accounts: readonly T[],
  owners: KeyOwners,
) {
  function requested(ctx: RuntimeContext): string[] {
    return ctx.req
      ? requestedAccounts(ctx.req)
      : (names.safeParse(ctx.accounts).data ?? []);
  }
  function pick(ctx: RuntimeContext): T {
    const [name = null, ...others] = requested(ctx);
    if (others.length)
      throw new AppError('ACCOUNT_CONFLICT', {
        message: 'The header and the address name different accounts.',
        status: 400,
      });
    const principal = principalOf(ctx);
    if (principal?.kind !== 'bot' && principal?.kind !== 'chats') {
      const found = accounts.find((account) => account.name === (name ?? MAIN_ACCOUNT));
      if (!found)
        throw new AppError('ACCOUNT_UNKNOWN', {
          message: 'The service has no account with this name.',
          status: 404,
        });
      return found;
    }
    const id =
      principal.kind === 'bot'
        ? owners.bot(principal.grantId)
        : owners.chats(principal.keyId);
    const found = accounts.find((account) => account.id === id);
    if (!found)
      throw accounts.some((account) => account.id === null)
        ? notReady()
        : new AppError('ACCOUNT_UNKNOWN', {
            message: 'The account of this key is not configured.',
            status: 404,
          });
    if (name !== null && name !== found.name)
      throw new AppError('ACCOUNT_CONFLICT', {
        message: 'This key belongs to another account.',
        status: 403,
      });
    return found;
  }
  return {
    /** For the journal: a call that names no existing account belongs to none. */
    find(ctx: RuntimeContext): T | null {
      try {
        return pick(ctx);
      } catch (error) {
        if (AppError.is(error)) return null;
        throw error;
      }
    },
    /** The same service on the chosen account. `template` supplies its contract. */
    route(kind: keyof RoutedServices, template: ServiceDef): ServiceDef {
      return {
        ...template,
        methods: Object.fromEntries(
          Object.entries(template.methods).map(([key, method]) => [
            key,
            {
              ...method,
              async handler(ctx: RuntimeContext) {
                const chosen = pick(ctx).services?.[kind].methods[key];
                if (!chosen) throw notReady();
                return chosen.handler(ctx);
              },
            },
          ]),
        ),
      };
    },
  };
}

const notReady = () =>
  new AppError('ACCOUNT_NOT_READY', {
    message: 'This Telegram account is not connected yet.',
    status: 503,
    retryable: true,
  });
