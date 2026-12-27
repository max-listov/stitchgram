import { explainHostRefusal, type HostRefusalHints } from 'stitchkit/service-host';
import { requireUnused } from './port';

interface ServiceState {
  installed: boolean;
  running: boolean;
  pid: number | null;
  /** An installation was cut off halfway: nobody stopped the service. */
  unfinished: boolean;
  /** launchd starts every installed service, so only systemd says it. */
  startsAtBoot?: boolean;
}

/** What the services of launchd and systemd in StitchKit have in common. */
export interface SystemService {
  install(options?: {
    force?: boolean;
    keepStopped?: boolean;
  }): Promise<ServiceState & { action: 'installed' | 'updated' | 'unchanged' }>;
  restart(): Promise<ServiceState>;
  stop(): Promise<ServiceState>;
  status(): Promise<ServiceState>;
  uninstall(options?: { app?: 'keep' | 'remove' }): Promise<boolean>;
}

/** The background service of this computer, whichever system starts it. */
export interface ServiceManager {
  /**
   * Installs, repairs or starts. A healthy current service stays as it is. With `keepStopped` a service that a
   * person stopped gets the new version and stays stopped.
   */
  install(options?: {
    force?: boolean;
    keepStopped?: boolean;
  }): Promise<{ action: 'installed' | 'updated' | 'unchanged' }>;
  restart(): Promise<object>;
  stop(): Promise<object>;
  status(): Promise<{
    installed: boolean;
    running: boolean;
    startsAtBoot: boolean;
    unfinished: boolean;
  }>;
  /** Removes the service only. Configuration, session, profiles and history stay. */
  uninstall(options?: { removeApp?: boolean }): Promise<{ serviceRemoved: boolean }>;
}

const HINTS: HostRefusalHints = {
  FOREIGN_OWNER:
    'Use that installation. To replace it, remove its service first and run this command again.',
};

/** The calls of StitchGram for a service. Whoever makes them owns this computer, so they say why the system refused. */
export function managed(
  service: SystemService,
  { port, refuse }: { port(): number; refuse?(): void },
): ServiceManager {
  const explained = <Result>(work: () => Promise<Result>) =>
    explainHostRefusal(async () => {
      refuse?.();
      return work();
    }, HINTS);
  return {
    install: ({ force = false, keepStopped = false } = {}) =>
      explained(async () => {
        // Another installation is refused before anything here changes.
        const { pid, installed, unfinished } = await service.status();
        const staysStopped = keepStopped && installed && pid === null && !unfinished;
        // Two services on one session would disturb each other, so another owner of the port stops the installation.
        if (pid === null && !staysStopped) requireUnused(port());
        return service.install({ force, keepStopped });
      }),
    restart: () => explained(() => service.restart()),
    stop: () =>
      explained(async () => {
        const before = await service.status();
        return before.installed ? service.stop() : before;
      }),
    status: () =>
      explained(async () => {
        const found = await service.status();
        return { ...found, startsAtBoot: found.startsAtBoot ?? found.installed };
      }),
    uninstall: ({ removeApp = false } = {}) =>
      explained(async () => ({
        serviceRemoved: await service.uninstall({ app: removeApp ? 'remove' : 'keep' }),
      })),
  };
}
