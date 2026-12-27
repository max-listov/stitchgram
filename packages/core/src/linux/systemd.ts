import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { serviceSearchPath } from 'stitchkit/process';
import {
  createSystemdService,
  type SystemdHostAdapter,
  type SystemdService,
} from 'stitchkit/service-host';
import {
  repositoryRoot,
  SEPARATE_COMMAND,
  SEPARATE_HOME,
  SEPARATE_USER,
  standalone,
  stateRoot,
} from '../core/paths';
import { managed, type ServiceManager } from '../host/managed';
import { askService, localToken, servicePort } from '../host/service';
import { PROCESSES } from '../macos/bundle';

/** What a test replaces. */
export interface LinuxInstallation {
  /** The compiled program, or Bun with the sources of a checkout. */
  program: { path: string; args: string[]; compiled: boolean; workingDirectory: string };
  home: string;
  port(): number;
  ready(port: number, signal: AbortSignal): Promise<'current'>;
  systemd?: SystemdHostAdapter;
}

/** Only on Linux a checkout runs its sources in the background. */
function ownProgram(): LinuxInstallation['program'] {
  if (standalone)
    return {
      path: process.execPath,
      args: ['serve'],
      compiled: true,
      workingDirectory: stateRoot,
    };
  const bun = Bun.which('bun') ?? join(homedir(), '.bun', 'bin', 'bun');
  if (!existsSync(bun)) throw new Error(`There is no Bun at ${bun}`);
  return {
    path: bun,
    args: ['src/server/index.ts'],
    compiled: false,
    workingDirectory: join(repositoryRoot, 'packages', 'core'),
  };
}
const thisInstallation = (): LinuxInstallation => ({
  program: ownProgram(),
  home: homedir(),
  port: servicePort,
  ready: askService,
});

/** The service runs in the user's own systemd manager. No root access is needed. */
export function linuxService(
  here: LinuxInstallation = thisInstallation(),
): SystemdService {
  const { program, home } = here;
  return createSystemdService({
    name: 'stitchgram',
    scope: 'user',
    program,
    ...(program.compiled && { processes: PROCESSES }),
    unit: {
      description: 'StitchGram Telegram account service',
      workingDirectory: program.workingDirectory,
      environment: {
        HOME: home,
        PATH: serviceSearchPath({ first: [dirname(program.path)], homeDirectory: home }),
      },
      killMode: 'mixed',
      umask: '0077',
      noNewPrivileges: true,
    },
    ready: (signal) => here.ready(here.port(), signal),
    homeDirectory: home,
    ...(here.systemd && { adapter: here.systemd }),
  });
}

/** The service of this computer can belong to a user of its own. A second one would take the same account. */
function refuseSeparated(home: string) {
  const unit = join(home, '.config', 'systemd', 'user', 'stitchgram.service');
  if (home === SEPARATE_HOME || existsSync(unit) || !existsSync(SEPARATE_COMMAND)) return;
  throw new AppError('FOREIGN_OWNER', {
    message: `The StitchGram service of this computer runs as the user ${SEPARATE_USER}.`,
    status: 409,
    hint: 'Its owner manages it with stitchgram-owner.',
  });
}

export function linuxServiceManager(
  here: LinuxInstallation = thisInstallation(),
): ServiceManager {
  return managed(linuxService(here), {
    port: here.port,
    refuse: () => refuseSeparated(here.home),
  });
}

export async function verifyLinuxService() {
  const service = linuxService();
  const [status, isCurrent] = [await service.status(), await service.isCurrent()];
  const request = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${servicePort()}/`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    }).then(
      (response) => response.status,
      () => null,
    );
  const token = localToken();
  const http = {
    unauthorized: await request({}),
    authorized: token ? await request({ authorization: `Bearer ${token}` }) : null,
  };
  const failures = [
    ...(status.running ? [] : ['not-running']),
    ...(isCurrent ? [] : ['not-current']),
    ...(status.startsAtBoot ? [] : ['does-not-start-at-boot']),
    ...(http.unauthorized === 401 ? [] : ['unauthenticated-request-not-refused']),
    ...(http.authorized === 200 ? [] : ['authenticated-request-failed']),
  ];
  return { ok: failures.length === 0, failures, status, http };
}
