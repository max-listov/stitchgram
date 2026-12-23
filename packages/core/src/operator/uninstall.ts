import { existsSync } from 'node:fs';
import { type Installation, signedInAccounts } from './setup';
import { type EndSession, signOut } from './sign-out';

export interface UninstallResult {
  removed: string[];
  kept: string[];
  /** Accounts whose session is still saved here and still works. */
  signedIn: string[];
}

/** With `endSession` every account signs out first. If one fails, nothing is removed. */
export async function uninstall(
  installation: Installation,
  options: {
    endSession?: EndSession;
    /** Removes one part. `false`: it was not here. */
    parts: { name: string; remove(): unknown }[];
    /** Files and folders that stay when they exist. */
    keeps: string[];
  },
): Promise<UninstallResult> {
  const { root, sessions } = installation;
  const accounts = await signedInAccounts(root, sessions);
  if (options.endSession && accounts.length > 0)
    await signOut(installation, accounts, options.endSession);
  const removed: string[] = [];
  for (const { name, remove } of options.parts)
    if ((await remove()) !== false) removed.push(name);
  return {
    removed,
    kept: options.keeps.filter((path) => existsSync(path)),
    signedIn: await signedInAccounts(root, sessions),
  };
}
