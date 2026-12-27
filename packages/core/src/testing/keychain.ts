import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { $ } from 'bun';
import { refuseKeychainWindows } from '../core/session';

export { refuseKeychainWindows };

/** Makes the keychain of a process whose HOME is a temporary folder. The one of the person stays out of reach. */
export async function temporaryKeychain(path: string): Promise<void> {
  await $`mkdir -p ${dirname(path)} ${join(dirname(path), '..', 'Preferences')}`;
  if (!existsSync(path)) await $`security create-keychain -p fixture ${path}`.quiet();
  await $`security list-keychains -d user -s ${path}`.quiet();
  await $`security default-keychain -d user -s ${path}`.quiet();
  await $`security unlock-keychain -p fixture ${path}`.quiet();
  if (!(await $`security default-keychain`.text()).includes(path))
    throw new Error('This is not the keychain of the test');
  // The first call loads the list of keychains, so it comes after the new one.
  refuseKeychainWindows();
}
