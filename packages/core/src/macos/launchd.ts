import { homedir } from 'node:os';
import { join } from 'node:path';
import { inspectLaunchdJob, type LaunchdHostAdapter } from 'stitchkit/service-host';
import {
  createMacosService,
  type MacosCommandRunner,
  type MacosService,
} from 'stitchkit/service-host/macos';
import { repositoryRoot, standalone, stateRoot } from '../core/paths';
import { managed, type ServiceManager } from '../host/managed';
import { askService, programPath, servicePort } from '../host/service';
import { PROCESSES, PROGRAM_VARIABLE, SERVE, STITCHGRAM_APP } from './bundle';
import { ownParts, type ServiceParts } from './service-app';
import { serviceLogPath } from './service-log';

/** What a checkout or a test replaces. */
export interface MacInstallation {
  /** Where the program stands. */
  program: string;
  /** What marked the service of this installation before. */
  earlier: string[];
  /** Null for a program that carries no app: launchd then starts the program itself. */
  parts: ServiceParts | null;
  home: string;
  port(): number;
  ready(port: number, signal: AbortSignal): Promise<'current'>;
  readyTimeoutMs?: number;
  system?: { launchd: LaunchdHostAdapter; runner: MacosCommandRunner };
}
const thisInstallation: MacInstallation = {
  program: programPath(),
  // Up to version 0.7.4 a checkout ran its sources, and its folder marked the service.
  earlier: standalone ? [] : [repositoryRoot],
  parts: process.platform === 'darwin' ? ownParts() : null,
  home: homedir(),
  port: servicePort,
  ready: askService,
};

export const plistOf = (label: string, home = homedir()) =>
  join(home, 'Library', 'LaunchAgents', `${label}.plist`);
export const servicePlistPath = plistOf(STITCHGRAM_APP.label);

function serviceOf(here: MacInstallation): MacosService {
  const { program, parts } = here;
  const place = parts?.program;
  return createMacosService({
    label: STITCHGRAM_APP.label,
    // The app stands at one path for all of them, so this name tells the installations apart.
    installation: program,
    earlierInstallations: here.earlier,
    ...(parts && {
      bundle: {
        name: STITCHGRAM_APP.product,
        identifier: STITCHGRAM_APP.bundleId,
        teamIdentifier: parts.team,
        install: parts.app,
      },
      processes: PROCESSES,
      // Up to version 0.7.2 an installed program was the service without an app.
      movedFrom: [program],
    }),
    program: {
      path: program,
      args: SERVE,
      ...(place && { install: () => place(program) }),
    },
    // The app runs its commands with this program.
    environment: { [PROGRAM_VARIABLE]: program },
    ...(!parts && { workingDirectory: stateRoot }),
    logPath: serviceLogPath(here.home),
    homeDirectory: here.home,
    ready: (signal) => here.ready(here.port(), signal),
    ...(here.readyTimeoutMs && { readyTimeoutMs: here.readyTimeoutMs }),
    ...(here.system && { adapter: here.system.launchd, runner: here.system.runner }),
  });
}

export const inspectStitchGramLaunchdJob = () =>
  inspectLaunchdJob({
    label: STITCHGRAM_APP.label,
    uid: process.getuid?.(),
    domain: 'auto',
  });

/** The background service on this Mac. */
export function macServiceManager(
  changes: Partial<MacInstallation> = {},
): ServiceManager {
  const here = { ...thisInstallation, ...changes };
  return managed(serviceOf(here), { port: here.port });
}
