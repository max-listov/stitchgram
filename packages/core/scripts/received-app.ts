import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runTextCommand } from 'stitchkit/process';
import {
  inspectMacosApp,
  resolveSigningIdentity,
  verifySignedBundle,
} from 'stitchkit/service-host/macos';
import { stitchGramVersion } from '../src/core/version';
import { APP } from '../src/macos/app/identity';

/**
 * The signed app that another Mac built. It has to be this version of StitchGram, signed by the same team
 * whose identity signs the programs here.
 */
export async function receivedApp(archive: string, work: string) {
  const folder = join(work, 'received.noindex');
  await runTextCommand({
    executable: '/usr/bin/ditto',
    args: ['-x', '-k', archive, folder],
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 60_000,
  });
  const names = readdirSync(folder);
  if (names.length !== 1 || names[0] !== `${APP.name}.app`)
    throw new Error(`${archive} has to contain ${APP.name}.app and nothing else.`);
  const appPath = join(folder, `${APP.name}.app`);
  const { teamIdentifier } = await verifySignedBundle({
    bundlePath: appPath,
    expectedBundleId: APP.bundleId,
    requireHardenedRuntime: true,
  });
  const { version } = await inspectMacosApp({
    bundlePath: appPath,
    bundleIdentifier: APP.bundleId,
  });
  if (version !== stitchGramVersion)
    throw new Error(`The app is ${version}, and the program is ${stitchGramVersion}.`);
  return { appPath, identity: await resolveSigningIdentity({ teamId: teamIdentifier }) };
}
