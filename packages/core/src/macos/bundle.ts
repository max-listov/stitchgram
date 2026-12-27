import { homedir } from 'node:os';
import { join } from 'node:path';
import { macosServiceAppPath, verifySignedBundle } from 'stitchkit/service-host/macos';
import { stitchGramVersion } from '../core/version';

export const STITCHGRAM_APP = {
  /** StitchKit keeps the app of a service at `~/.local/libexec/<product> Service.app`. */
  product: 'StitchGram',
  name: 'StitchGram Service',
  archive: 'StitchGramService.app.zip',
  bundleId: 'com.stitchgram.service',
  label: 'com.stitchgram.service',
  executable: 'stitchgram-launcher',
  version: stitchGramVersion,
  infoPlist: {
    NSLocalNetworkUsageDescription:
      'StitchGram serves its local Telegram account API on this Mac.',
  },
} as const;

/** The names in the list of processes: `stitchgram-launcher`, `stitchgram-service` and `stitchgram-guard`. */
export const PROCESSES = { product: 'stitchgram' };

/**
 * The only thing that the launcher starts the program with. Every program of the person can write a job for launchd
 * that names this launcher, so it takes no other arguments and passes on no other variables.
 */
export const SERVE = ['serve'];
/** The app reads it from the definition of the service. The service itself must not start what it names. */
export const PROGRAM_VARIABLE = 'STITCHGRAM_PROGRAM';

/**
 * What the program is signed as. It is not the app of the service: whoever starts the program with a variable that
 * turns it into Bun gets a program without the rights of the service. The keychain knows the program by this name.
 */
export const PROGRAM_ID = 'com.stitchgram.cli';

/** The only place that knows where the launcher of the service and its program stand. */
export interface BundlePaths {
  appPath: string;
  launcherPath: string;
  /** The program under the name of the service. */
  servicePath: string;
}

export function defaultBundlePaths(home = homedir()): BundlePaths {
  const appPath = macosServiceAppPath({
    name: STITCHGRAM_APP.product,
    homeDirectory: home,
  });
  return {
    appPath,
    launcherPath: join(appPath, 'Contents', 'MacOS', STITCHGRAM_APP.executable),
    servicePath: join(
      appPath,
      '..',
      `${STITCHGRAM_APP.label}.programs`,
      `${PROCESSES.product}-service`,
    ),
  };
}

export function verifyStitchGramBundleSignature(
  appPath = defaultBundlePaths().appPath,
  expectedTeamId?: string,
) {
  return verifySignedBundle({
    bundlePath: appPath,
    expectedBundleId: STITCHGRAM_APP.bundleId,
    requireHardenedRuntime: true,
    ...(expectedTeamId ? { expectedTeamId } : {}),
  });
}
