import { join } from 'node:path';
import { createNativePackaging } from 'stitchkit/files/packaging';

export interface CliTarget {
  platform: 'darwin' | 'linux';
  architecture: 'arm64' | 'x64';
}

/**
 * Builds the CLI, which is also the service. `archives` are the signed Mac apps that it carries.
 * Returns the files that the program is made of.
 */
export async function compileCli(options: {
  outfile: string;
  target?: CliTarget;
  archives?: string[];
}): Promise<string[]> {
  const { outfile, target, archives = [] } = options;
  const { platform, architecture } = target ?? {
    platform: process.platform,
    architecture: process.arch,
  };
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, '../src/cli/index.ts'), ...archives],
    compile: {
      outfile,
      // The folder of the caller must not configure the program.
      autoloadDotenv: false,
      autoloadBunfig: false,
      ...(target
        ? { target: `bun-${target.platform}-${target.architecture}` as const }
        : {}),
    },
    metafile: true,
    loader: { '.zip': 'file' },
    // Two CommonJS libraries use this name only as a label. Bun would write the path of the build folder instead.
    define: { __filename: JSON.stringify('/stitchgram') },
    plugins: nativeFiles(platform, architecture),
    naming: { asset: '[name].[ext]' },
  });
  if (!result.success)
    throw new AggregateError(result.logs, `The build of ${outfile} failed`);
  return Object.keys(result.metafile?.inputs ?? {});
}

/** Replacing an installed app is one atomic step. It needs StitchKit's native file operations. */
function nativeFiles(platform: string, architecture: string) {
  if (platform !== 'darwin' || (architecture !== 'arm64' && architecture !== 'x64'))
    return [];
  const native = createNativePackaging({ platform, architecture, delivery: 'embedded' });
  if (native.state !== 'ready')
    throw new Error(`StitchKit native files are not available: ${native.code}`);
  return [native.plugin];
}
