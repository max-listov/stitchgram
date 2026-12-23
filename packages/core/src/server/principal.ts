import { createAuthHook } from 'stitchkit/server';
import { type Principal, principalOf } from '../access/principal';
import { HttpError } from '../core/errors';
import { assertAuthorized } from './auth';

export interface ScopedKeys {
  /** The grant of a `tgt_` key that still works. */
  bot?(token: string): string | null;
  /** The `tgk_` key with this token, also after its end: the refusal then names the key. */
  chats?(token: string): string | null;
}
export function principalPolicy(token: string, scoped: ScopedKeys = {}) {
  if (!token) throw new Error('The service needs an operator key');
  function resolve(request: Request): Principal | null {
    const bearer =
      request.headers.get('authorization')?.replace(/^Bearer /, '') ??
      request.headers.get('x-api-token');
    if (bearer?.startsWith('tgt_')) {
      const grantId = scoped.bot?.(bearer);
      return grantId ? { kind: 'bot', grantId } : null;
    }
    if (bearer?.startsWith('tgk_')) {
      const keyId = scoped.chats?.(bearer);
      return keyId ? { kind: 'chats', keyId } : null;
    }
    try {
      assertAuthorized(request, token);
      return { kind: 'operator' };
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) return null;
      throw error;
    }
  }
  const authorize = createAuthHook({
    resolve: async (ctx) => (ctx.req ? resolve(ctx.req) : null),
    inject: (ctx, principal) => {
      ctx.principal = principal;
    },
    resolveFromContext: principalOf,
    rules: {
      account: (p) => p?.kind === 'operator',
      test: (p) => p?.kind === 'bot',
      chats: (p) => p?.kind === 'chats',
      // The account service checks each call of a key against its chats.
      telegram: (p) => p?.kind === 'operator' || p?.kind === 'chats',
    },
  });
  return { resolve, authorize };
}
