import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { inspectLaunchdJob, type LaunchdHostAdapter } from 'stitchkit/service-host';
import { createMacosService, type MacosService } from 'stitchkit/service-host/macos';
import { z } from 'zod';
import { repositoryRoot, standalone } from '../core/paths';
import type { ServiceManager } from '../host/manager';
import {
  anotherInstallation,
  buildServicePathEnv,
  programPath,
  readTheLog,
  type ServiceProgram,
  servicePort,
  serviceProgram,
  waitForHttpReady,
} from '../host/service';
import {
  defaultBundlePaths,
  STITCHGRAM_APP,
  verifyStitchGramBundleSignature,
} from './bundle';
import { checkoutServiceApp, releasedServiceApp, type ServiceApp } from './service-app';
import { serviceLogPath } from './service-log';

export const LEGACY_DEVKIT_LABEL = 'com.stitchdevkit.process.stitchgram';

/** What differs between a checkout and an installed program, and what a test replaces. */
export interface MacInstallation {
  program(): ServiceProgram;
  checkout: string | null;
  home: string;
  port(): number;
  ready(port: number, signal: AbortSignal): Promise<void>;
  /** Null for a program that carries no app: launchd then starts the program itself. */
  app: ServiceApp | null;
  launchd?: LaunchdHostAdapter;
}
const thisInstallation: MacInstallation = {
  program: serviceProgram,
  checkout: standalone ? null : repositoryRoot,
  home: homedir(),
  port: servicePort,
  ready: waitForHttpReady,
  app: standalone ? releasedServiceApp() : checkoutServiceApp,
};

const plistOf = (label: string, home = homedir()) =>
  join(home, 'Library', 'LaunchAgents', `${label}.plist`);
export const servicePlistPath = plistOf(STITCHGRAM_APP.label);

function serviceOf(
  here: MacInstallation,
  { force, identity }: { force?: boolean; identity?: string } = {},
): MacosService {
  const { command, workingDirectory, environment } = here.program();
  const [executable, ...args] = command;
  const { app } = here;
  return createMacosService({
    label: STITCHGRAM_APP.label,
    // The app stands at one path for all of them, so this name tells the installations apart.
    installation: here.checkout ?? executable,
    ...(app && {
      bundle: {
        name: STITCHGRAM_APP.product,
        identifier: STITCHGRAM_APP.bundleId,
        teamIdentifier: () => app.team(identity),
        install: (bundlePath: string) =>
          app.place(bundlePath, {
            program: executable,
            workingDirectory,
            identity,
            force,
          }),
      },
    }),
    // Up to version 0.7.2 an installed program was the service without an app.
    ...(app && !here.checkout && { movedFrom: [executable] }),
    program: here.checkout
      ? { executable: STITCHGRAM_APP.executable }
      : { path: executable, args },
    environment: {
      PATH: buildServicePathEnv(executable, workingDirectory, here.home),
      // The app runs its commands with this program, so a service from a checkout has the same buttons.
      STITCHGRAM_PROGRAM: programPath(),
      ...environment,
    },
    workingDirectory,
    logPath: serviceLogPath(here.home),
    homeDirectory: here.home,
    async ready(signal) {
      await here.ready(here.port(), signal);
      return 'current';
    },
    ...(here.launchd && { adapter: here.launchd, runner: here.launchd }),
  });
}

export function inspectStitchGramLaunchdJob(
  label: string = STITCHGRAM_APP.label,
  adapter?: LaunchdHostAdapter,
) {
  return inspectLaunchdJob({
    label,
    uid: process.getuid?.(),
    domain: 'auto',
    ...(adapter && { adapter }),
  });
}

function listenersOn(port: number): string[] {
  const { stdout } = Bun.spawnSync([
    '/usr/sbin/lsof',
    '-nP',
    `-iTCP:${port}`,
    '-sTCP:LISTEN',
    '-t',
  ]);
  return stdout.toString().split('\n').filter(Boolean);
}

/** Two services on one session would disturb each other, so another owner of either stops the installation. */
async function requireFree(here: MacInstallation) {
  const legacy = await inspectStitchGramLaunchdJob(LEGACY_DEVKIT_LABEL, here.launchd);
  if (legacy.loaded || existsSync(plistOf(LEGACY_DEVKIT_LABEL, here.home)))
    throw new Error(
      `Refused to start a second service while legacy ${LEGACY_DEVKIT_LABEL} is still registered. Remove it first so only one process owns the Telegram session.`,
    );
  const port = here.port();
  const listeners = listenersOn(port);
  if (listeners.length > 0 && (await serviceOf(here).status()).pid === null)
    throw new Error(
      `Port ${port} is already in use by PID ${listeners.join(', ')}. Stop that process first.`,
    );
}

const failure = z.object({ code: z.string(), message: z.string() });
/** Says in the words of StitchGram why the service was refused or did not start. */
async function explained<T>(here: MacInstallation, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    const { data } = failure.safeParse(cause);
    switch (data?.code) {
      case 'FOREIGN_OWNER':
        throw anotherInstallation(data.message, cause);
      case 'FOREIGN_HOME':
        throw new AppError('FOREIGN_HOME', { message: data.message, status: 409, cause });
      // Only the log of the service knows why it ended or is not ready.
      case 'NOT_READY':
      case 'UNSTABLE_CANDIDATE':
        throw new Error(readTheLog(serviceLogPath(here.home)), { cause });
      default:
        throw cause;
    }
  }
}

/** The background service on this Mac. */
export function macServiceManager(
  changes: Partial<MacInstallation> = {},
): ServiceManager {
  const here = { ...thisInstallation, ...changes };
  const status = async () => {
    const found = await serviceOf(here).status();
    return { ...found, startsAtBoot: found.installed };
  };
  return {
    install: (options) =>
      explained(here, async () => {
        const service = serviceOf(here, options);
        // Another installation is refused before anything here changes.
        await service.status();
        await requireFree(here);
        return service.install({ force: options?.force ?? false });
      }),
    restart: () =>
      explained(here, async () => {
        const service = serviceOf(here);
        // Until `install` moves it, the service of an earlier version has its app somewhere else.
        if (here.checkout && !(await service.status()).movePending)
          await verifyStitchGramBundleSignature(defaultBundlePaths(here.home).appPath);
        return service.restart();
      }),
    stop: () =>
      explained(here, async () => {
        const service = serviceOf(here);
        const before = await service.status();
        return before.installed ? service.stop() : before;
      }),
    status: () => explained(here, status),
    /** Removes the service only. Configuration, session, profiles and history stay. */
    uninstall: ({ removeApp = false } = {}) =>
      explained(here, async () => ({
        serviceRemoved: await serviceOf(here).uninstall({
          app: removeApp && here.app ? 'remove' : 'keep',
        }),
      })),
  };
}
