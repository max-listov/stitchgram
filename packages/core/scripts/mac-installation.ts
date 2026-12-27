import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { installedProgram, repositoryRoot, stateRoot } from '../src/core/paths';
import { buildApp, buildServiceApp, packApp } from '../src/macos/app/build';
import { APP } from '../src/macos/app/identity';
import { STITCHGRAM_APP } from '../src/macos/bundle';
import { macServiceManager } from '../src/macos/launchd';
import { builtParts, type ServiceParts } from '../src/macos/service-app';
import { migrateRuntimeFolders } from '../src/operator/migrate-folders';
import { notListed } from '../src/operator/settle';
import { listInStitchMux } from '../src/programs/stitchmux';
import { compileCli } from './compile-cli';
import { earlierCheckout } from './earlier-checkout';

/** Builds the same program as a release, with the DEV icon in both of its apps. */
export async function buildInstallation({
  outfile = join(repositoryRoot, 'dist', 'service', 'stitchgram'),
  identity: chosen,
}: {
  outfile?: string;
  identity?: string;
} = {}): Promise<Required<ServiceParts>> {
  const { appPath, identity, teamIdentifier } = await buildApp(
    chosen ? { identity: chosen } : {},
  );
  const service = await buildServiceApp(identity);
  const [app, serviceArchive] = await Promise.all([
    packApp(appPath, APP.archive),
    packApp(service, STITCHGRAM_APP.archive),
  ]);
  await compileCli({
    outfile,
    identity,
    files: { [APP.archive]: app, [STITCHGRAM_APP.archive]: serviceArchive },
  });
  return builtParts({ program: outfile, app: service, team: teamIdentifier });
}

/** Installs the build as the service of this Mac. A failed build changes nothing. */
export async function installBuild(parts: ServiceParts, force = false) {
  const earlier = await earlierCheckout({ from: repositoryRoot, to: stateRoot });
  await earlier?.move();
  await migrateRuntimeFolders({ cleanLegacyRun: false });
  const result = await macServiceManager({ parts }).install({ force });
  await migrateRuntimeFolders({ cleanLegacyRun: true });
  await earlier?.forget();
  await listInstalled();
  return result;
}

/** The installer of a release does the same for its program. */
export async function listInstalled() {
  const listed = await listInStitchMux(installedProgram);
  if (listed.status === 'failed') console.error(notListed(listed.reason));
}

export const isConfigured = () => existsSync(join(stateRoot, '.env'));
