/**
 * Builds the files of a release into dist/release: one program for each system, the SDK, the installer and the licenses.
 * It runs on a Mac, because the app and the Mac programs are signed there. It publishes nothing and never sees
 * the key of the releases: `seal:release` signs the finished folder. `--only darwin-arm64` builds for one system.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNativeCommand } from 'stitchkit/process';
import { PRODUCT_RELEASE_FILES } from 'stitchkit/products';
import { notarizeMacosApp } from 'stitchkit/service-host/macos';
import { packageSdk } from '../../shared/scripts/package-sdk';
import { repositoryRoot } from '../src/core/paths';
import { buildApp, packApp } from '../src/macos/app/build';
import { refuseBuildPath } from './build-path';
import { compileCli } from './compile-cli';
import { releaseLicenses } from './licenses';
import { notaryKey } from './notarize';
import { LICENSES, programName, releaseFolder, systems } from './release-files';
import { requireFreeOrSame, sdkSubject } from './sdk-release';

if (process.platform !== 'darwin')
  throw new Error('Build a release on a Mac: it contains the signed Mac app.');

const [option, only] = process.argv.slice(2);
const targets = systems.filter(
  (target) =>
    option === undefined ||
    (option === '--only' && programName(target) === `stitchgram-${only}`),
);
if (targets.length === 0)
  throw new Error(
    `Usage: build:release [--only <${systems.map(({ platform, architecture }) => `${platform}-${architecture}`).join('|')}>]`,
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
const { identity, appPath } = await buildApp();
// The program carries the app in an archive, where a search does not see it.
refuseBuildPath(appPath);
if (notary) await notarizeMacosApp({ path: appPath, credentials: notary });
const app = await packApp();
const work = mkdtempSync(join(tmpdir(), 'stitchgram-release-'));
try {
  const rights = join(work, 'entitlements.plist');
  writeFileSync(rights, entitlements);
  const inputs = new Set<string>();
  for (const target of targets) {
    const name = programName(target);
    const outfile = join(releaseFolder, name);
    // The app is built for Apple silicon.
    const used = await compileCli({
      outfile,
      target,
      ...(target.platform === 'darwin' && target.architecture === 'arm64' ? { app } : {}),
    });
    for (const input of used) inputs.add(input);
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
  }
  const sdk = await packageSdk(join(work, 'sdk'));
  copyFileSync(join(work, 'sdk', sdk.archive), join(releaseFolder, sdk.archive));
  console.log(
    `${sdk.archive}: ${await requireFreeOrSame(await sdkSubject(releaseFolder))}`,
  );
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
