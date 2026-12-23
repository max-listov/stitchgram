import { MAIN_ACCOUNT } from '@stitchgram/shared';
import { AppError } from 'stitchkit/contract';
import { forgetAccount, readAccounts } from '../accounts/config';
import { environment } from '../env';
import { replaceOperatorKey } from '../server/operator-key';
import type { EndSessionOptions, EndSessionResult } from './end-session';
import {
  type Installation,
  portOf,
  readSettings,
  savedKeys,
  signedInAccounts,
  startService,
  whileStopped,
} from './setup';

export interface SignOutResult {
  accounts: { account: string; result: EndSessionResult }[];
  /** `removed`: the service cannot run without the main account, so nothing starts it any more. */
  service: 'running' | 'removed' | 'none';
  /** Accounts whose session is still saved here and still works. */
  signedIn: string[];
}
export type EndSession = (options: EndSessionOptions) => Promise<EndSessionResult>;

/**
 * Signs accounts out of Telegram, the main one last. The journal, the keys and the archives stay.
 * The first failure ends it: the accounts after it stay signed in, and the service runs again.
 */
export async function signOut(
  installation: Installation,
  names: readonly string[],
  endSession: EndSession,
): Promise<SignOutResult> {
  const { root, sessions, manager, signal } = installation;
  const keys = savedKeys(root);
  const signedIn = await signedInAccounts(root, sessions);
  const listed = readAccounts(root);
  // An additional account whose session is gone has nothing to end, but it is still on the list.
  const missing = names.find(
    (name) =>
      !signedIn.includes(name) &&
      (name === MAIN_ACCOUNT || !listed.some((known) => known.name === name)),
  );
  if (missing !== undefined || !keys)
    throw new AppError('NOT_SIGNED_IN', {
      message: `The account "${missing ?? MAIN_ACCOUNT}" is not signed in here.`,
      status: 404,
    });
  const chosen = listed.filter(({ name }) => names.includes(name)).reverse();
  const accounts: SignOutResult['accounts'] = [];
  const installed = await whileStopped(installation, async () => {
    for (const files of chosen) {
      const result = signedIn.includes(files.name)
        ? await endSession({ session: sessions(files.name), keys, signal })
        : 'already-ended';
      accounts.push({ account: files.name, result });
      if (files.name !== MAIN_ACCOUNT) forgetAccount(root, files);
    }
  });
  const left = await signedInAccounts(root, sessions);
  if (!installed) return { accounts, service: 'none', signedIn: left };
  if (names.includes(MAIN_ACCOUNT)) {
    await manager?.uninstall();
    return { accounts, service: 'removed', signedIn: left };
  }
  await startService(installation);
  return { accounts, service: 'running', signedIn: left };
}

/** Gives the service a new operator key. The previous one stops working at once. */
export async function rotateKey(
  installation: Installation,
  configured = environment.API_AUTH_TOKEN,
  home?: string,
): Promise<{ otherProfiles: string[] }> {
  const { root } = installation;
  if (configured || readSettings(root).API_AUTH_TOKEN)
    throw new AppError('KEY_IS_CONFIGURED', {
      message: 'This service takes its key from API_AUTH_TOKEN.',
      status: 409,
      hint: 'Change the value there, then restart the service.',
    });
  let replaced: { otherProfiles: string[] } = { otherProfiles: [] };
  const installed = await whileStopped(installation, async () => {
    replaced = replaceOperatorKey(portOf(root), home);
  });
  if (installed) await startService(installation);
  return replaced;
}
