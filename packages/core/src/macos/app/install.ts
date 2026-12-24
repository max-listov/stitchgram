import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import {
  inspectMacosApp,
  installMacosApp,
  MacosAppError,
  type MacosAppErrorCode,
  MacosBundleInstallError,
  MacosCodesignError,
  uninstallMacosApp,
} from 'stitchkit/service-host/macos';
import { ownTeam } from '../team';
import { APP } from './identity';

const installedApp = (home = homedir()) => join(home, 'Applications', `${APP.name}.app`);
const place = (bundlePath: string) => ({ bundlePath, bundleIdentifier: APP.bundleId });

function refuse(message: string, hint?: string, cause?: unknown): never {
  throw new AppError('APP_NOT_AVAILABLE', {
    message,
    status: 400,
    cause,
    ...(hint ? { hint } : {}),
  });
}
function requireMac() {
  if (process.platform !== 'darwin')
    refuse(
      'The StitchGram app needs macOS.',
      'On this system the service and every CLI command work without the app.',
    );
}

const HINTS: Partial<Record<MacosAppErrorCode, string>> = {
  FOREIGN_OWNER: 'Move that app away, then install again.',
  STILL_RUNNING: 'Choose Quit Completely in its menu bar menu and try again.',
};
/** What a person can do about a refusal of the installer. Any other error is a defect and stays as it is. */
function explained(error: unknown): never {
  if (error instanceof MacosAppError) refuse(error.message, HINTS[error.code], error);
  if (error instanceof MacosCodesignError || error instanceof MacosBundleInstallError)
    refuse(error.message, undefined, error);
  throw error;
}

export async function appStatus(app = installedApp()) {
  requireMac();
  const found = await inspectMacosApp(place(app)).catch((error: unknown) => {
    // Another product, or the service launcher, can stand at the same path.
    if (error instanceof MacosAppError && error.code === 'FOREIGN_OWNER') return null;
    return explained(error);
  });
  return {
    installed: found?.installed ?? false,
    version: found?.version ?? null,
    running: (found?.pids.length ?? 0) > 0,
    path: app,
  };
}

/** The app has to have the signature of `team`, by default the one of this program. */
export async function installApp(
  archive: Blob,
  options: { app?: string; open?: boolean; team?: string } = {},
) {
  requireMac();
  const { app = installedApp(), open = true, team = await ownTeam() } = options;
  const work = await mkdtemp(join(tmpdir(), 'stitchgram-app-'));
  try {
    const source = join(work, APP.archive);
    await Bun.write(source, archive);
    const { state } = await installMacosApp({
      ...place(app),
      source,
      teamIdentifier: team,
      open,
      // An app that runs without a window comes back without one.
      quietArgs: ['--menu-only'],
    }).catch(explained);
    const action: 'installed' | 'updated' | 'unchanged' =
      state === 'current' ? 'unchanged' : state;
    return { action, ...(await appStatus(app)) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Removes the app only. The service, profiles and journal stay. */
export async function uninstallApp(app = installedApp()) {
  requireMac();
  await uninstallMacosApp(place(app)).catch(explained);
  return { action: 'uninstalled' as const, ...(await appStatus(app)) };
}

/** The macOS build of the CLI carries the signed app. Other builds do not. */
const embeddedApp = () =>
  Bun.embeddedFiles.find(
    (blob) => 'name' in blob && String(blob.name).endsWith(APP.archive),
  );

export const hasBundledApp = () =>
  process.platform === 'darwin' && embeddedApp() !== undefined;

export function bundledApp(): Blob {
  requireMac();
  return (
    embeddedApp() ??
    refuse(
      'This CLI was built without the app.',
      'Run `bun run app:install` in the StitchGram checkout.',
    )
  );
}
