import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import {
  checkSystemdUnit,
  createDefaultSystemdHostAdapter,
  installAndStartSystemdUnit,
  reloadSystemdUnit,
  renderSystemdServiceUnit,
  type SystemdHostAdapter,
  systemdMainPid,
} from 'stitchkit/service-host';
import { SEPARATE_COMMAND, SEPARATE_HOME, SEPARATE_USER } from '../core/paths';
import { environment } from '../env';
import {
  anotherInstallation,
  buildServicePathEnv,
  localToken,
  readTheLog,
  type ServiceProgram,
  servicePort,
  serviceProgram,
  waitForHttpReady,
} from '../host/service';

const SYSTEMCTL = '/usr/bin/systemctl';
const scope = 'user' as const;

/** The service runs in the user's own systemd manager. No root access is needed. */
export interface LinuxService extends ServiceProgram {
  unitName: string;
  unitPath: string;
  port: number;
}

export function linuxService(overrides: Partial<LinuxService> = {}): LinuxService {
  const unitName = overrides.unitName ?? 'stitchgram.service';
  return {
    unitName,
    unitPath: join(homedir(), '.config', 'systemd', 'user', unitName),
    port: overrides.port ?? servicePort(),
    ...(overrides.command
      ? { command: overrides.command, workingDirectory: homedir(), environment: {} }
      : serviceProgram()),
    ...overrides,
  };
}

export function renderLinuxUnit(service: LinuxService, home = homedir()): string {
  return renderSystemdServiceUnit({
    description: 'StitchGram Telegram account service',
    scope,
    type: 'exec',
    execStart: service.command,
    workingDirectory: service.workingDirectory,
    environment: {
      HOME: home,
      PATH: buildServicePathEnv(
        service.command[0],
        service.workingDirectory,
        home,
        'linux',
      ),
      ...service.environment,
    },
    restart: 'always',
    restartSec: 5,
    // The network can be absent for a long time after boot.
    startLimitIntervalSec: 0,
    // The drain takes up to 15 seconds and forced cleanup up to 5.
    timeoutStopSec: 25,
    killMode: 'mixed',
    umask: '0077',
    noNewPrivileges: true,
    wantedBy: ['default.target'],
  });
}

/** A login over SSH or `su` can lack the address of the user's systemd manager. */
function connectUserManager() {
  const uid = process.getuid?.();
  environment.XDG_RUNTIME_DIR ??= `/run/user/${uid}`;
  if (!existsSync(join(environment.XDG_RUNTIME_DIR, 'systemd', 'private')))
    throw new Error(
      `No systemd user manager for ${userInfo().username}. Run: loginctl enable-linger ${userInfo().username}`,
    );
}

/** Without lingering, systemd stops the service at logout and does not start it at boot. */
function startsAtBoot() {
  return existsSync(`/var/lib/systemd/linger/${userInfo().username}`);
}

/** Starts the service at boot. Most systems allow it for one's own user without a password. */
export async function enableStartAtBoot(): Promise<boolean> {
  if (startsAtBoot()) return true;
  await createDefaultSystemdHostAdapter().runCommand(
    '/usr/bin/loginctl',
    ['--no-ask-password', 'enable-linger'],
    { timeoutMs: 15_000 },
  );
  return startsAtBoot();
}

async function systemctl(adapter: SystemdHostAdapter, ...args: string[]) {
  const result = await adapter.runCommand(SYSTEMCTL, ['--user', ...args], {
    timeoutMs: 40_000,
  });
  if (result.exitCode !== 0)
    throw new Error(`systemctl ${args.join(' ')} failed: ${result.stderr.trim()}`);
}

async function ready(service: LinuxService) {
  try {
    await waitForHttpReady(service.port);
  } catch (error) {
    throw new Error(readTheLog(`journalctl --user -u ${service.unitName} -n 50`), {
      cause: error,
    });
  }
}

/** The program of the installed unit, or null without one. */
function installedProgram({ unitPath }: LinuxService): string | null {
  if (!existsSync(unitPath)) return null;
  return /^ExecStart="?([^"\s]+)/m.exec(readFileSync(unitPath, 'utf8'))?.[1] ?? null;
}

export async function statusLinuxService(service = linuxService()) {
  const found = installedProgram(service);
  if (found === null && homedir() !== SEPARATE_HOME && existsSync(SEPARATE_COMMAND))
    throw anotherInstallation(
      `The StitchGram service of this computer runs as the user ${SEPARATE_USER}. Its owner manages it with stitchgram-owner.`,
    );
  connectUserManager();
  if (found !== null && found !== service.command[0])
    throw anotherInstallation(
      `This computer already has a StitchGram service that runs ${found}.`,
    );
  const check = await checkSystemdUnit({
    unitName: service.unitName,
    unitPath: service.unitPath,
    expectedContent: renderLinuxUnit(service),
    scope,
  });
  return {
    installed: existsSync(service.unitPath),
    running: check.activeState === 'active' && check.mainPid !== null,
    unit: check.status,
    state: check.activeState,
    pid: check.mainPid,
    startsAtBoot: startsAtBoot() && check.unitFileState === 'enabled',
    unitPath: service.unitPath,
    log: `journalctl --user -u ${service.unitName}`,
  };
}

async function apply(service: LinuxService, install: boolean) {
  connectUserManager();
  mkdirSync(dirname(service.unitPath), { recursive: true });
  const before = await systemdMainPid({ unitName: service.unitName, scope });
  const run = install ? installAndStartSystemdUnit : reloadSystemdUnit;
  await run({
    unitName: service.unitName,
    unitPath: service.unitPath,
    content: renderLinuxUnit(service),
    scope,
    startupTimeoutMs: 15_000,
    stabilityMs: 2_000,
  });
  await ready(service);
  return { previousPid: before, ...(await statusLinuxService(service)) };
}

export async function installLinuxService(service = linuxService()) {
  const before = await statusLinuxService(service);
  if (before.running && before.unit === 'matches')
    return { action: 'unchanged' as const, ...before };
  if (before.pid === null) {
    const held = await fetch(`http://127.0.0.1:${service.port}/`, {
      signal: AbortSignal.timeout(2_000),
    }).then(
      () => true,
      () => false,
    );
    if (held)
      throw new Error(
        `Port ${service.port} is already in use. Stop the process that owns it first.`,
      );
  }
  return {
    action: before.installed ? ('updated' as const) : ('installed' as const),
    ...(await apply(service, true)),
  };
}

export async function restartLinuxService(service = linuxService()) {
  if (!existsSync(service.unitPath)) throw new Error('Install the service first');
  return { action: 'restarted' as const, ...(await apply(service, false)) };
}

export async function stopLinuxService(service = linuxService()) {
  if ((await statusLinuxService(service)).running)
    await systemctl(createDefaultSystemdHostAdapter(), 'stop', service.unitName);
  return { action: 'stopped' as const, ...(await statusLinuxService(service)) };
}

/** Removes the unit only. Configuration, session, profiles and history stay. */
export async function uninstallLinuxService(service = linuxService()) {
  await statusLinuxService(service);
  const adapter = createDefaultSystemdHostAdapter();
  if (existsSync(service.unitPath)) {
    await systemctl(adapter, 'disable', '--now', service.unitName);
    await adapter.removeFile(service.unitPath);
    await systemctl(adapter, 'daemon-reload');
  }
  return { action: 'uninstalled' as const, ...(await statusLinuxService(service)) };
}

export async function verifyLinuxService(service = linuxService()) {
  const status = await statusLinuxService(service);
  const request = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${service.port}/`, {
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
    ...(status.unit === 'matches' ? [] : [`unit-${status.unit}`]),
    ...(status.state === 'active' && status.pid !== null ? [] : ['not-running']),
    ...(status.startsAtBoot ? [] : ['does-not-start-at-boot']),
    ...(http.unauthorized === 401 ? [] : ['unauthenticated-request-not-refused']),
    ...(http.authorized === 200 ? [] : ['authenticated-request-failed']),
  ];
  return { ok: failures.length === 0, failures, status, http };
}
