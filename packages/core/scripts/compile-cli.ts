import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderProductInstaller } from 'stitchdevkit/release/installable';
import { runTextCommand } from 'stitchkit/process';
import { PRODUCT_RELEASE_FILES, type ProductBuild } from 'stitchkit/products';
import { type BunProgramTarget, buildBunProgram } from 'stitchkit/service-host';
import { repositoryRoot } from '../src/core/paths';
import { PROGRAM_ID } from '../src/macos/bundle';
import { installer } from './installer';

const entry = join(import.meta.dir, '../src/cli/index.ts');
/** Two CommonJS libraries use this name only as a label. Bun would write the path of the build folder instead. */
const label = { __filename: JSON.stringify('/stitchgram') };

/** `status` tells what the program was built from. A source folder without Git has no commit. */
async function currentBuild(release: boolean): Promise<ProductBuild> {
  const commit = await runTextCommand({
    executable: 'git',
    args: ['-C', repositoryRoot, 'rev-parse', 'HEAD'],
    timeoutMs: 10_000,
  }).then(
    ({ stdout }) => stdout.trim(),
    () => '',
  );
  return {
    kind: release ? 'release' : 'development',
    ...(commit && { commit }),
    at: new Date().toISOString(),
  };
}

/**
 * Builds the CLI, which is also the service. It carries the installer for `update` and `files`, the signed apps of
 * a Mac, under their names. With `identity` it is signed, and only a signed program can be the service of a Mac.
 * It returns the files that the program is made of, because their licenses belong to a release.
 */
export async function compileCli(options: {
  outfile: string;
  target?: BunProgramTarget;
  files?: Record<string, string>;
  identity?: string;
  /** Built for a release. Every other build is from a working tree. */
  release?: boolean;
}): Promise<readonly string[]> {
  const { outfile, target, files, identity, release = false } = options;
  const work = await mkdtemp(join(tmpdir(), 'stitchgram-installer-'));
  try {
    const script = join(work, PRODUCT_RELEASE_FILES.installer);
    await Bun.write(script, renderProductInstaller(installer));
    const carried = { ...files, [PRODUCT_RELEASE_FILES.installer]: script };
    const { inputs } = await buildBunProgram({
      entry,
      outputPath: outfile,
      define: {
        ...label,
        STITCHGRAM_BUILD: JSON.stringify(await currentBuild(release)),
      },
      files: carried,
      ...(target && { target }),
      ...(identity && { signing: { identifier: PROGRAM_ID, identity } }),
    });
    // What it carries was made by this build and belongs to StitchGram.
    const own = new Set(Object.values(carried));
    return inputs.filter((file) => !own.has(file));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
