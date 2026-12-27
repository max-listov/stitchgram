import { existsSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repositoryRoot } from '../src/core/paths';

function resolves(specifier: string, from: string) {
  try {
    Bun.resolveSync(specifier, from);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_MODULE_NOT_FOUND'
    )
      return false;
    throw error;
  }
}

/** A dependency from `vendor` that Git ignores works here and is missing in a clone. */
const ignored = Bun.spawnSync(
  ['git', 'ls-files', '--others', '--ignored', '--exclude-standard', '--', 'vendor'],
  { cwd: repositoryRoot },
);
if (!ignored.success) throw new Error(ignored.stderr.toString());
const missing = ignored.stdout.toString().trim();
if (missing) throw new Error(`Git ignores a vendored dependency: ${missing}`);

/** Fresh lockfile installations, without account config or parent workspace dependencies. */
for (const production of [false, true]) {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-isolated-install-'));
  try {
    for (const path of [
      'package.json',
      'bun.lock',
      'packages/core/package.json',
      'packages/core/tsconfig.json',
      'packages/core/src',
      'packages/shared/package.json',
      'packages/shared/tsconfig.json',
      'packages/shared/src',
      ...(existsSync(join(repositoryRoot, 'vendor')) ? ['vendor'] : []),
    ]) {
      await cp(join(repositoryRoot, path), join(dir, path), { recursive: true });
    }
    for (const cmd of [
      [
        'bun',
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
        ...(production ? ['--production'] : []),
      ],
      ['bun', 'test', 'packages/core/src/server/surface.test.ts'],
      // Every module that the program can load, also those that no test here loads.
      [
        ...['bun', 'build', 'packages/core/src/cli/index.ts', '--target', 'bun'],
        ...['--external', '*.webp', '--outdir', join(dir, 'built')],
      ],
    ]) {
      const run = Bun.spawn(cmd, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, exit] = await Promise.all([
        new Response(run.stdout).text(),
        new Response(run.stderr).text(),
        run.exited,
      ]);
      console.log(stdout + stderr);
      if (exit !== 0) throw new Error(`Isolated ${cmd.join(' ')} failed: ${exit}`);
    }
    const core = join(dir, 'packages/core');
    const aiPresent = resolves('ai', core);
    const mcpLeafResolved = resolves('stitchkit/tools/mcp', core);
    const devkitPresent = resolves('stitchdevkit', dir);
    if (aiPresent)
      throw new Error('AI SDK is unexpectedly installed in the isolated MCP-only graph');
    if (!mcpLeafResolved || !resolves('big-integer', core))
      throw new Error('The isolated service is missing runtime dependencies');
    if (production === devkitPresent)
      throw new Error(`Unexpected DevKit installation for production=${production}`);
    console.log(
      JSON.stringify({
        production,
        devkitPresent,
        aiPresent,
        mcpLeafResolved,
        configCopied: false,
        accountConnected: false,
      }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
