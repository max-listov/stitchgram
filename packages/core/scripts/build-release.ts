/**
 * Builds the files of a release into dist/release: one program for each system, the SDK, the installer and the licenses.
 * It runs on a Mac, because the app and the Mac programs are signed there. It publishes nothing and never sees
 * the key of the releases: `seal:release` signs the finished folder. `--only darwin-arm64` builds for one system.
 * `--app <archive>` takes the signed app that another Mac built, because only the app needs the newest Xcode.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runNativeCommand } from 'stitchkit/process';
import { PRODUCT_RELEASE_FILES } from 'stitchkit/products';
import { notarizeMacosApp } from 'stitchkit/service-host/macos';
import { packageSdk } from '../../shared/scripts/package-sdk';
import { repositoryRoot } from '../src/core/paths';
import { buildApp, buildServiceApp, packApp } from '../src/macos/app/build';
import { APP } from '../src/macos/app/identity';
import { STITCHGRAM_APP } from '../src/macos/bundle';
import { refuseTreeBuild } from '../src/macos/tree-build';
import { refuseBuildPath } from './build-path';
import { type CliTarget, compileCli } from './compile-cli';
import { releaseLicenses } from './licenses';
import { notaryKey } from './notarize';
import { receivedApp } from './received-app';
import { LICENSES, programName, releaseFolder, systems } from './release-files';
import { requireFreeOrSame, requirePublishedPeers, sdkSubject } from './sdk-release';

if (process.platform !== 'darwin')
  throw new Error('Build a release on a Mac: it contains the signed Mac app.');

const { values: options } = parseArgs({
  options: { only: { type: 'string' }, app: { type: 'string' } },
});
const targets = systems.filter(
  (target) =>
    options.only === undefined || programName(target) === `stitchgram-${options.only}`,
);
if (targets.length === 0)
  throw new Error(
    `Usage: build:release [--only <${systems.map(({ platform, architecture }) => `${platform}-${architecture}`).join('|')}>] [--app <archive>]`,
  );
const notary = notaryKey();

/** Bun compiles JavaScript while it runs, which the hardened runtime allows only by name. */
const entitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>
`;

async function codesign(args: string[]) {
  const result = await runNativeCommand({
    executable: '/usr/bin/codesign',
    args,
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 120_000,
    capture: true,
    maxOutputBytes: 1024 * 1024,
  });
  if (result.exitCode !== 0)
    throw new Error(
      `codesign ${args[0]} failed: ${new TextDecoder().decode(result.stderr).trim()}`,
    );
}

rmSync(releaseFolder, { recursive: true, force: true });
mkdirSync(releaseFolder, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'stitchgram-release-'));
try {
  const { identity, appPath } = options.app
    ? await receivedApp(resolve(options.app), work)
    : await buildApp({ release: true });
  const rights = join(work, 'entitlements.plist');
  writeFileSync(rights, entitlements);

  async function finishApp(path: string, archive: string) {
    // The program carries the app in an archive, where a search does not see it.
    refuseBuildPath(path);
    await refuseTreeBuild(path);
    if (notary) await notarizeMacosApp({ path, credentials: notary });
    return packApp(path, archive);
  }
  async function buildProgram(target: CliTarget) {
    const name = programName(target);
    const outfile = join(releaseFolder, name);
    const used = await compileCli({
      outfile,
      target,
      archives: await archivesFor(target),
    });
    refuseBuildPath(outfile);
    if (target.platform === 'darwin') {
      await codesign([
        '--force',
        '--options',
        'runtime',
        '--timestamp',
        '--entitlements',
        rights,
        '--identifier',
        'com.stitchgram.cli',
        '--sign',
        identity,
        outfile,
      ]);
      await codesign(['--verify', '--strict', outfile]);
      if (notary) await notarizeMacosApp({ path: outfile, credentials: notary });
    }
    console.log(name);
    return used;
  }
  // Apple answers slowly, so a program waits only for the apps that it carries.
  const app = finishApp(appPath, APP.archive);
  const service = buildServiceApp(identity, { release: true }).then((path) =>
    finishApp(path, STITCHGRAM_APP.archive),
  );
  /** The app is built for Apple silicon, the app of the service for every Mac. */
  async function archivesFor({ platform, architecture }: CliTarget) {
    if (platform !== 'darwin') return [];
    return Promise.all(architecture === 'arm64' ? [service, app] : [service]);
  }
  const [, , ...used] = await Promise.all([app, service, ...targets.map(buildProgram)]);
  const inputs = new Set(used.flat());
  const sdk = await packageSdk(join(work, 'sdk'), undefined, true);
  copyFileSync(join(work, 'sdk', sdk.archive), join(releaseFolder, sdk.archive));
  const sdkState = await requireFreeOrSame(await sdkSubject(releaseFolder));
  requirePublishedPeers(sdkState, sdk.builtWithPreview);
  console.log(`${sdk.archive}: ${sdkState}`);
  writeFileSync(join(releaseFolder, LICENSES), releaseLicenses([...inputs]));
  copyFileSync(
    join(repositoryRoot, 'scripts', 'install.sh'),
    join(releaseFolder, PRODUCT_RELEASE_FILES.installer),
  );
  console.log(
    `${releaseFolder}\n${notary ? 'Notarized by Apple.' : 'Not notarized.'} Next: bun run seal:release`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
