import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type EnsureSignedBundleResult,
  ensureSignedBundle,
  type MacosIconSource,
  verifySignedBundle,
} from 'stitchkit/service-host/macos';
import { repositoryRoot } from '../core/paths';
import { stitchGramVersion } from '../core/version';
import { serverEntry } from '../host/service';

export const STITCHGRAM_APP = {
  name: 'StitchGram Service',
  bundleId: 'com.stitchgram.service',
  label: 'com.stitchgram.service',
  executable: 'stitchgram-launcher',
  version: stitchGramVersion,
  iconBackground: '#EBF5FF',
} as const;

/** The only place that knows where the launcher of the service stands. */
export interface BundlePaths {
  appPath: string;
  launcherPath: string;
  avatarPngPath: string;
}

export function defaultBundlePaths(home = homedir()): BundlePaths {
  const appPath = join(home, 'Applications', `${STITCHGRAM_APP.name}.app`);
  return {
    appPath,
    launcherPath: join(appPath, 'Contents', 'MacOS', STITCHGRAM_APP.executable),
    avatarPngPath: join(repositoryRoot, 'docs', 'brand', 'avatar.png'),
  };
}

export function readStitchGramIconSource(
  avatarPngPath = defaultBundlePaths().avatarPngPath,
): MacosIconSource {
  if (!existsSync(avatarPngPath)) {
    throw new Error(`StitchGram brand icon not found at ${avatarPngPath}`);
  }
  return {
    kind: 'png',
    bytes: new Uint8Array(readFileSync(avatarPngPath)),
    applySquircleFrame: true,
    backgroundColor: STITCHGRAM_APP.iconBackground,
  };
}

export async function ensureStitchGramAppBundle(options: {
  bunPath: string;
  workingDirectory: string;
  identity?: string | null;
  expectedTeamId?: string;
  force?: boolean;
}): Promise<EnsureSignedBundleResult & { launcherPath: string }> {
  const { appPath: bundlePath, launcherPath, avatarPngPath } = defaultBundlePaths();

  const result = await ensureSignedBundle({
    bundlePath,
    bundleIdentifier: STITCHGRAM_APP.bundleId,
    bundleName: STITCHGRAM_APP.name,
    displayName: STITCHGRAM_APP.name,
    executableName: STITCHGRAM_APP.executable,
    bundleVersion: STITCHGRAM_APP.version,
    shortVersionString: STITCHGRAM_APP.version,
    lsBackgroundOnly: true,
    requireHardenedRuntime: true,
    extraInfoPlistEntries: {
      NSLocalNetworkUsageDescription:
        'StitchGram serves its local Telegram account API on this Mac.',
    },
    icon: readStitchGramIconSource(avatarPngPath),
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

  return { ...result, launcherPath };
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
