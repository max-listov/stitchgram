import { stateRoot } from '../src/core/paths';
import { accountSessions } from '../src/core/session';
import { serviceManager } from '../src/host/manager';
import { verifyLinuxService } from '../src/linux/systemd';
import { verifyLiveMacService } from '../src/macos/verify-live';
import { signedInAccounts } from '../src/operator/setup';
import { buildInstallation, installBuild } from './mac-installation';

/** Manages the service. On a Mac `install` builds the program first. The program has the other actions in `stitchgram service`. */
const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest);

function optionValue(name: string): string | undefined {
  const index = rest.indexOf(name);
  if (index < 0) return undefined;
  const value = rest[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
  return value;
}

const manager = serviceManager();
const commands: Record<string, () => Promise<object>> = {
  install: async () => {
    const force = flags.has('--force');
    if (process.platform !== 'darwin') return manager.install({ force });
    const identity = optionValue('--identity');
    return installBuild(await buildInstallation(identity ? { identity } : {}), force);
  },
  restart: () => manager.restart(),
  stop: () => manager.stop(),
  status: () => manager.status(),
  verify: () =>
    process.platform === 'darwin'
      ? verifyLiveMacService({ loginItem: flags.has('--login-item') })
      : verifyLinuxService(),
  // The session of these accounts still works. `logout` ends it.
  uninstall: async () => ({
    ...(await manager.uninstall({ removeApp: flags.has('--remove-app') })),
    signedIn: await signedInAccounts(stateRoot, accountSessions(stateRoot)),
  }),
};
const run = command ? commands[command] : undefined;
if (!run) {
  console.error(
    `Usage: service <${Object.keys(commands).join('|')}>${process.platform === 'darwin' ? ' [--force] [--identity <sha1|name>] [--remove-app] [--login-item]' : ''}`,
  );
  process.exit(2);
}
const result = await run();
console.log(JSON.stringify(result, null, 2));
if ('ok' in result && !result.ok) process.exitCode = 1;
