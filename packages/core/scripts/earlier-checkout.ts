import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { writeFileAtomicSync } from 'stitchkit/files';
import {
  createDefaultLaunchdHostAdapter,
  type LaunchdHostAdapter,
  readLaunchdPlist,
} from 'stitchkit/service-host';
import { z } from 'zod';
import { readAccounts } from '../src/accounts/config';
import { accountSessions, type Sessions, sessionFile } from '../src/core/session';
import { STITCHGRAM_APP } from '../src/macos/bundle';
import { plistOf } from '../src/macos/launchd';

/**
 * Up to version 0.7.4 a checkout on a Mac ran its sources with Bun and kept the configuration in its own folder.
 * The service that this folder still names keeps working with the copies when the new one does not start.
 * Temporary: this file goes away with the release after the next one.
 */
const SETTINGS = /^(?:\.env|accounts\.json|(?:watch|events)(?:\.[^.]+)?\.json)$/;
const MARK = 'STITCHKIT_SERVICE_INSTALLATION';
const definition = z.object({ EnvironmentVariables: z.record(z.string(), z.string()) });

interface Earlier {
  /** The checkout, and the folder that every installation on a Mac uses now. */
  from: string;
  to: string;
  home?: string;
  launchd?: LaunchdHostAdapter;
  /** Bun may read the items that it has made. No other program can do that without a question from macOS. */
  sessions?: Sessions;
  moved?: Sessions;
}

/** The configuration that is still in the checkout. Null when there is nothing to move. */
export async function earlierCheckout({
  from,
  to,
  home = homedir(),
  launchd = createDefaultLaunchdHostAdapter(),
  sessions = accountSessions(from),
  moved = accountSessions(to),
}: Earlier) {
  const plist = plistOf(STITCHGRAM_APP.label, home);
  const { data } = definition.safeParse(
    await readLaunchdPlist({ path: plist, adapter: launchd }),
  );
  const owner = data?.EnvironmentVariables[MARK];
  const runsHere = owner === from;
  // The installation refuses the service of somebody else, and nothing may have moved then.
  if (owner !== undefined && !runsHere) return null;
  if (!existsSync(join(from, '.env'))) return null;
  const names = readdirSync(from).filter((name) => SETTINGS.test(name));
  const accounts = readAccounts(from).map(({ name }) => name);
  const taken = names.filter((name) => existsSync(join(to, name)));
  for (const name of taken) {
    // An interrupted move has left the same files, and it goes on.
    if ((await textOf(join(to, name))) === (await textOf(join(from, name)))) continue;
    // The service has another configuration already, so the one of the checkout is not in use.
    if (!runsHere) return null;
    throw new AppError('TWO_CONFIGURATIONS', {
      message: `${join(from, name)} and ${join(to, name)} are different, so nothing was moved.`,
      status: 409,
      hint: 'Keep the one that you need, move the other away and run this command again.',
    });
  }
  return {
    /** Copies the settings and the sign-ins. The checkout keeps its own until the new service is ready. */
    async move() {
      mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const name of names) {
        writeFileAtomicSync(join(to, name), await textOf(join(from, name)), {
          mode: 0o600,
        });
        chmodSync(join(to, name), 0o600);
      }
      for (const account of accounts) {
        const session = await sessions(account).read();
        if (!session) continue;
        // Bun has run in the new place when an installation failed, and only Bun could read an item from then.
        await moved(account).remove();
        // The service puts it into the keychain as its own item and then deletes this file.
        writeFileAtomicSync(sessionFile(to, account), session, { mode: 0o600 });
      }
    },
    /** The new service has its own copies. */
    async forget() {
      for (const account of accounts) await sessions(account).remove();
      for (const name of names) rmSync(join(from, name));
    },
  };
}

const textOf = (path: string) => Bun.file(path).text();
