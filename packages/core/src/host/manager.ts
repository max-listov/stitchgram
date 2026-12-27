import { existsSync } from 'node:fs';
import { AppError } from 'stitchkit/contract';
import { linuxServiceManager } from '../linux/systemd';
import { macServiceManager } from '../macos/launchd';
import type { ServiceManager } from './managed';

const managers: Partial<Record<NodeJS.Platform, () => ServiceManager>> = {
  darwin: macServiceManager,
  linux: linuxServiceManager,
};

/** Null where no supported system starts services, for example in a container without systemd. */
export function findServiceManager(): ServiceManager | null {
  if (process.platform === 'linux' && !existsSync('/run/systemd/system')) return null;
  return managers[process.platform]?.() ?? null;
}

export function serviceManager(): ServiceManager {
  const manager = findServiceManager();
  if (!manager)
    throw new AppError('NO_SERVICE_MANAGER', {
      message:
        'This system has no launchd or systemd that could keep the service running.',
      status: 400,
      hint: 'Run the service in a terminal, or start it from your own supervisor.',
    });
  return manager;
}
