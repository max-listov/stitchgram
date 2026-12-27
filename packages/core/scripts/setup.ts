import { installedProgram, repositoryRoot, stateRoot } from '../src/core/paths';
import { earlierCheckout } from './earlier-checkout';
import {
  buildInstallation,
  installBuild,
  isConfigured,
  listInstalled,
} from './mac-installation';

/** On a Mac only the installed program signs in, because the keychain gives the sign-in to nobody else. */
async function program(): Promise<string[]> {
  if (process.platform !== 'darwin') return [process.execPath, 'src/cli/index.ts'];
  const parts = await buildInstallation();
  if (isConfigured() || (await earlierCheckout({ from: repositoryRoot, to: stateRoot })))
    await installBuild(parts);
  else {
    await parts.program(installedProgram);
    await listInstalled();
  }
  return [installedProgram];
}
const child = Bun.spawn([...(await program()), 'setup', ...process.argv.slice(2)], {
  stdio: ['inherit', 'inherit', 'inherit'],
});
process.exitCode = await child.exited;
