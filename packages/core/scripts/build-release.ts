/**
 * Builds the files of a release into dist/release: one program for each system, the SDK and the licenses.
 * It runs on a Mac, because the app and the Mac programs are signed there. It publishes nothing and never sees
 * the key of the releases: `seal:release` adds the installer and signs the finished folder. `--only darwin-arm64`
 * builds for one system. `--app <archive>` takes the signed app that another Mac built, because only the app needs
 * the newest Xcode.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  notarizeRelease,
  readNotaryCredentials,
  refuseBuildPath,
} from 'stitchdevkit/release/installable';
import { packageSdk } from '../../shared/scripts/package-sdk';
import { repositoryRoot } from '../src/core/paths';
import { environment } from '../src/env';
import { buildApp, buildServiceApp, packApp } from '../src/macos/app/build';
import { APP } from '../src/macos/app/identity';
import { STITCHGRAM_APP } from '../src/macos/bundle';
import { refuseTreeBuild } from '../src/macos/tree-build';
import { compileCli } from './compile-cli';
import { installer, LICENSES, product, releaseFolder } from './installer';
import { licenses } from './licenses';
import { receivedApp } from './received-app';
import { requireFreeOrSame, requirePublishedPeers, sdkSubject } from './sdk-release';

if (process.platform !== 'darwin')
  throw new Error('Build a release on a Mac: it contains the signed Mac app.');

const { values: options } = parseArgs({
  options: { only: { type: 'string' }, app: { type: 'string' } },
});
type System = (typeof installer.systems)[number];
const systems = installer.systems.filter(
  (system) => options.only === undefined || system === options.only,
);
if (systems.length === 0)
  throw new Error(
    `Usage: build:release [--only <${installer.systems.join('|')}>] [--app <archive>]`,
  );
const folders = [homedir(), repositoryRoot];
const secrets = { id: product.id, environment, home: homedir() };
/** Without the account of Apple the build is for a trial on this computer. */
const notary = await readNotaryCredentials(secrets);
const notarize = async (path: string) => {
  if (notary) await notarizeRelease({ ...secrets, paths: [path] });
};

rmSync(releaseFolder, { recursive: true, force: true });
mkdirSync(releaseFolder, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'stitchgram-release-'));
try {
  const { identity, appPath } = options.app
    ? await receivedApp(resolve(options.app), work)
    : await buildApp({ release: true });

  async function finishApp(path: string, archive: string) {
    // The program carries the app in an archive, where a search does not see it.
    await refuseBuildPath({ path, folders });
    await refuseTreeBuild(path);
    await notarize(path);
    return packApp(path, archive);
  }
  async function buildProgram(system: System) {
    const name = installer.program.replace('{system}', system);
    const outfile = join(releaseFolder, name);
    const mac = system.startsWith('darwin');
    const inputs = await compileCli({
      outfile,
      target: `bun-${system}`,
      release: true,
      ...(mac && { files: await appsFor(system), identity }),
    });
    await refuseBuildPath({ path: outfile, folders });
    if (mac) await notarize(outfile);
    console.log(name);
    return inputs;
  }
  // Apple answers slowly, so a program waits only for the apps that it carries.
  const app = finishApp(appPath, APP.archive);
  const service = buildServiceApp(identity, { release: true }).then((path) =>
    finishApp(path, STITCHGRAM_APP.archive),
  );
  /** The app is built for Apple silicon, the app of the service for every Mac. */
  const appsFor = async (system: System) => ({
    [STITCHGRAM_APP.archive]: await service,
    ...(system === 'darwin-arm64' && { [APP.archive]: await app }),
  });
  const [inputs] = await Promise.all([
    Promise.all(systems.map(buildProgram)),
    app,
    service,
  ]);
  const sdk = await packageSdk(releaseFolder, { allowPreview: true });
  const sdkState = await requireFreeOrSame(await sdkSubject(releaseFolder));
  requirePublishedPeers(sdkState, sdk.builtWithPreview);
  console.log(`${basename(sdk.tarball)}: ${sdkState}`);
  await Bun.write(
    join(releaseFolder, LICENSES),
    await licenses([...new Set(inputs.flat())]),
  );
  console.log(
    `${releaseFolder}\n${notary ? 'Notarized by Apple.' : 'Not notarized.'} Next: bun run seal:release`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
