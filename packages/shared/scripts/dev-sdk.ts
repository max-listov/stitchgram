import { resolve } from 'node:path';
import {
  computeSdkContentHash,
  defaultDevSdkDir,
  inspectDevSdkStatus,
  publishDevSdk,
} from 'stitchdevkit/dev-sdk';
import { z } from 'zod';
import { packageSdk, sdkMetadata, sdkName } from './package-sdk';

const root = resolve(import.meta.dir, '..');
const sdkDir = defaultDevSdkDir('stitchgram');
const version = z.object({ version: z.string().min(1) });

/** Include type-only inputs and the installed toolchain. Server edits do not rebuild the client. */
export async function sdkHash(directory = root) {
  const files = ['package.json', 'tsconfig.json'];
  for (const path of new Bun.Glob('{src,scripts}/**/*.ts').scanSync({ cwd: directory })) {
    if (!path.endsWith('.test.ts')) files.push(path);
  }
  const toolchain: Record<string, string> = { bun: Bun.version };
  for (const name of ['stitchkit', 'stitchdevkit', 'typescript', 'zod']) {
    const pkg = Bun.file(Bun.resolveSync(`${name}/package.json`, root));
    toolchain[name] = version.parse(await pkg.json()).version;
  }
  return computeSdkContentHash({ root: directory, files, inputs: { toolchain } });
}

export async function devSdkStatus(dir = sdkDir) {
  return inspectDevSdkStatus({
    sdkDir: dir,
    expectedPackage: sdkName,
    currentSourceHash: await sdkHash(),
  });
}

/** The inputs are read before and after packaging, so an edit in between publishes nothing. */
export async function buildDevSdk(
  dir = sdkDir,
  readInputs: () => Promise<string> = sdkHash,
) {
  const sdkContentHash = await readInputs();
  const { version: baseVersion } = await sdkMetadata({ allowPreview: true });
  const result = await publishDevSdk({
    sdkDir: dir,
    packageName: sdkName,
    baseVersion,
    sdkContentHash,
    head: `worktree:sha256:${sdkContentHash}`,
    sourceDir: root,
    async pack({ devVersion, stageDir }) {
      const { tarball } = await packageSdk(stageDir, { devVersion, allowPreview: true });
      if ((await readInputs()) !== sdkContentHash)
        throw new Error('SDK inputs changed during packaging');
      return { tarballPath: tarball };
    },
  });
  const status = await devSdkStatus(dir);
  if (
    status.state !== 'current' ||
    !status.matchesSource ||
    status.manifest?.tarballSha256 !== result.manifest.tarballSha256
  )
    throw new Error('Local SDK does not match the checked sources and archive');
  return result;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (!args.length) console.log(JSON.stringify(await buildDevSdk(), null, 2));
  else if (args.length === 1 && args[0] === '--status') {
    const status = await devSdkStatus();
    console.log(JSON.stringify(status, null, 2));
    if (status.state !== 'current' || status.matchesSource !== true) process.exitCode = 1;
  } else throw new Error('Usage: bun scripts/dev-sdk.ts [--status]');
}
