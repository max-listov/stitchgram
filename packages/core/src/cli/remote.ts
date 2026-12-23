import {
  accountHeader,
  activityContract,
  keyContract,
  keysContract,
  telegramContract,
  testAdminContract,
  testRunnerContract,
} from '@stitchgram/shared';
import { createHttpClient, type HttpClient } from 'stitchkit';
import { AppError } from 'stitchkit/contract';
import { implementRemote } from 'stitchkit/remote';
import type { z } from 'zod';
import { agentOf, cliOriginHeaders } from './origin';
import { type cliGlobals, profileStore } from './profile';

/** Keys for chosen chats and for bot tests. Every other key is the operator key and opens the whole account. */
const narrowKey = /^tg[kt]_/;

/** An agent takes the operator key only when somebody names its profile. This stops an accident and not a hostile program. */
function requireChosenKey(
  profile: { name: string; value: { token: string } },
  agent: string | null,
) {
  if (!agent || narrowKey.test(profile.value.token)) return;
  throw new AppError('AGENT_NEEDS_KEY', {
    message: `${agent} has no key of its own. The profile "${profile.name}" opens the whole Telegram account.`,
    status: 403,
    retryable: false,
    hint: `Ask the owner for a key for the chats that you need. If the owner wants you to use the whole account, add --profile ${profile.name}.`,
  });
}

/** Static discovery needs no profile; dispatch delegates to the configured StitchKit client. */
export function remoteSurface(store = profileStore(), agent = agentOf()) {
  let resolved: HttpClient | undefined;
  function http(): HttpClient {
    if (!resolved)
      throw new AppError('NOT_FOUND', { message: 'Select a configured profile' });
    return resolved;
  }
  const deferred: HttpClient = {
    get: (url, options) => http().get(url, options),
    head: (url, options) => http().head(url, options),
    post: (url, data, options) => http().post(url, data, options),
    put: (url, data, options) => http().put(url, data, options),
    patch: (url, data, options) => http().patch(url, data, options),
    delete: (url, options) => http().delete(url, options),
    setServerContext: (cookies) => http().setServerContext(cookies),
    subscribe: (listener) => http().subscribe(listener),
    logout: () => http().logout(),
    resetLogoutState: () => http().resetLogoutState(),
  };
  function remote(contract: Parameters<typeof implementRemote>[0]) {
    const service = implementRemote(contract, deferred);
    for (const method of Object.values(service.methods)) {
      const handle = method.handler;
      method.handler = async (context) => {
        try {
          return await handle(context);
        } catch (error) {
          // A transport timeout cannot establish the outcome of a Telegram effect.
          if (
            AppError.is(error) &&
            error.code === 'REQUEST_TIMEOUT' &&
            error.retryable === undefined
          )
            throw new AppError(error.code, {
              message: error.message,
              status: error.status,
              details: error.details,
              hint: error.hint,
              traceId: error.traceId,
              retryable: false,
              cause: error,
            });
          throw error;
        }
      };
    }
    return service;
  }
  return {
    services: [
      remote(telegramContract),
      remote(testAdminContract),
      remote(testRunnerContract),
      remote(keysContract),
      remote(keyContract),
      remote(activityContract),
    ],
    resolveAuth(globals: z.infer<typeof cliGlobals>) {
      const profile = store.resolve(globals.profile);
      if (globals.profile === undefined) requireChosenKey(profile, agent);
      const account = globals.account ?? profile.value.account;
      resolved = createHttpClient({
        baseUrl: profile.value.url,
        timeout: globals.timeoutMs ?? profile.value.timeoutMs,
        headers: {
          ...cliOriginHeaders(),
          ...(account ? { [accountHeader]: account } : {}),
          ...(profile.value.token
            ? { Authorization: `Bearer ${profile.value.token}` }
            : {}),
        },
        retry: { limit: 0 },
      });
      return { profile: profile.name };
    },
  };
}
