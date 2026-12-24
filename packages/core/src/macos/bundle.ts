import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type EnsureSignedBundleResult,
  ensureSignedBundle,
  macosServiceAppPath,
  verifySignedBundle,
} from 'stitchkit/service-host/macos';
import { stitchGramVersion } from '../core/version';
import { serverEntry } from '../host/service';
import { originOf } from './tree-build';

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

/** The only place that knows where the launcher of the service stands. */
export interface BundlePaths {
  appPath: string;
  launcherPath: string;
}

export function defaultBundlePaths(home = homedir()): BundlePaths {
  const appPath = macosServiceAppPath({
    name: STITCHGRAM_APP.product,
    homeDirectory: home,
  });
  return {
    appPath,
    launcherPath: join(appPath, 'Contents', 'MacOS', STITCHGRAM_APP.executable),
  };
}

export async function ensureStitchGramAppBundle(options: {
  bundlePath: string;
  bunPath: string;
  workingDirectory: string;
  identity?: string | null;
  expectedTeamId?: string;
  force?: boolean;
}): Promise<EnsureSignedBundleResult> {
  // Only a checkout makes the app this way. A release carries the finished one.
  const origin = originOf({});
  return ensureSignedBundle({
    bundlePath: options.bundlePath,
    bundleIdentifier: STITCHGRAM_APP.bundleId,
    bundleName: STITCHGRAM_APP.name,
    displayName: STITCHGRAM_APP.name,
    executableName: STITCHGRAM_APP.executable,
    bundleVersion: STITCHGRAM_APP.version,
    shortVersionString: STITCHGRAM_APP.version,
    lsBackgroundOnly: true,
    requireHardenedRuntime: true,
    extraInfoPlistEntries: { ...STITCHGRAM_APP.infoPlist, ...origin.infoPlist },
    icon: origin.icon,
    launcher: {
      targetExecutable: options.bunPath,
      fixedArgs: [serverEntry],
      forwardArgv: false,
      requireLaunchdParent: true,
      workingDirectory: options.workingDirectory,
    },
    ...(options.identity !== undefined ? { signingIdentity: options.identity } : {}),
    ...(options.expectedTeamId ? { expectedTeamId: options.expectedTeamId } : {}),
    ...(options.force ? { force: true } : {}),
  });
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
