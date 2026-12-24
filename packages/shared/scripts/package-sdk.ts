#!/usr/bin/env bun
import { deepStrictEqual } from 'node:assert';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { writeFileAtomic } from 'stitchkit/files';
import { buildClientPackage, type ClientPackage } from 'stitchkit/files/packaging';
import { z } from 'zod';
import { product } from '../src/product';

const root = resolve(import.meta.dir, '..');
const repoRoot = resolve(root, '../..');
export const sdkName = '@stitchgram/sdk';
const home = `https://github.com/${product.repository}`;
const entries = {
  '.': join(root, 'src/sdk.ts'),
  './testing': join(root, 'src/testing.ts'),
  './telegram': join(root, 'src/schemas/telegram.ts'),
  './product': join(root, 'src/product.ts'),
};
const browserEntries = [
  '.',
  './testing',
  './telegram',
  './product',
] satisfies (keyof typeof entries)[];
const requiredExports = {
  '.': [
    'createStitchGramClient',
    'createStitchGramTestClient',
    'StitchGramError',
    'telegramContract',
  ],
  './testing': [
    'testAdminContract',
    'testRunnerContract',
    'testGrantInput',
    'testGrantUpdate',
    'testGrant',
    'testAction',
    'testPublicAction',
    'testCall',
    'testStatus',
    'testReceipt',
    'testResult',
    'testGrantDraft',
    'testToken',
    'fingerprint',
    'actionKey',
  ],
  './telegram': [
    'telegramInputs',
    'telegramOutputs',
    'messageSchema',
    'verificationSchema',
  ],
  './product': ['product'],
};

// The application entrypoint supplies DirectoryInboxStateSchema. Its I/O
// implementations live in separate subpaths and must stay out of clients.
const forbiddenModules = [
  '@stitchgram/core',
  '@stitchgram/shared',
  'packages/core/',
  'src/server/',
  'stitchdevkit',
  'stitchkit/server',
  'stitchkit/files',
  'stitchkit/tools/mcp',
  'stitchkit/application/directory-inbox',
  'stitchkit/application/diagnostic-journal',
  'stitchkit/application/grammy',
  'stitchkit/application/opentelemetry',
  '@modelcontextprotocol/server',
  'teleproto',
  'bun:sqlite',
  'node:sqlite',
  'node:child_process',
  'node:fs',
  'better-auth',
  'react',
  'react-dom',
  'stitchkit-ui',
];

const versionRange = z
  .string()
  .min(1)
  .refine((range) => !range.includes(':'));
const peerNames = ['stitchkit', 'zod'] as const;
const peers = z.strictObject({ stitchkit: versionRange, zod: versionRange });
const previewReceipt = z.object({
  schema: z.literal('package-preview/v1'),
  name: z.string().min(1),
  archive: z.string().regex(/^vendor\/[^:]+\.tgz$/),
});
const sdkDeclaration = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  peerDependencies: peers,
});

/** Each package installed from an archive in the repository, with the exact path of that archive. */
async function installedPreviews() {
  const dir = join(repoRoot, '.devkit/previews');
  const archives = new Map<string, string>();
  if (!existsSync(dir)) return archives;
  for (const entry of await readdir(dir)) {
    if (!entry.endsWith('.json')) continue;
    const { name, archive } = previewReceipt.parse(
      await Bun.file(join(dir, entry)).json(),
    );
    archives.set(name, archive);
  }
  return archives;
}

function dependencySpec(name: string, previews: ReadonlyMap<string, string>) {
  const archive = previews.get(name);
  return z
    .string()
    .min(1)
    .refine(
      (range) =>
        !range.includes(':') ||
        (archive !== undefined && range === `file:../../${archive}`),
    );
}
const engines = z.strictObject({ node: versionRange, bun: versionRange });
const packedManifest = z.object({
  name: z.literal(sdkName),
  version: z.string(),
  private: z.literal(true).optional(),
  publishConfig: z.strictObject({ access: z.literal('public') }).optional(),
  type: z.literal('module'),
  engines,
  license: z.literal('MIT'),
  peerDependencies: peers,
  dependencies: z.never().optional(),
  scripts: z.never().optional(),
});

function peerManifest(peer: string) {
  return Bun.resolveSync(`${peer}/package.json`, root);
}

async function checkArchive(built: ClientPackage, bytes: Uint8Array) {
  const files = await new Bun.Archive(bytes).files();
  const manifest = files.get('package/package.json');
  if (
    !manifest ||
    !files.has('package/LICENSE') ||
    !files.has('package/README.md') ||
    files.size !== built.files.length
  ) {
    throw new Error('Packed SDK file list differs from the verified installation');
  }
  for (const { path } of built.files) {
    const file = files.get(`package/${path}`);
    if (!file) throw new Error(`Missing SDK archive file ${path}`);
    if (!path.endsWith('.d.ts')) continue;
    const types = await file.text();
    if (
      /workspace:|node_modules\/|file:\/\//.test(types) ||
      types.includes(`${resolve(root, '../..')}/`)
    ) {
      throw new Error(`Local dependency in SDK declaration ${path}`);
    }
  }
  return packedManifest.parse(JSON.parse(await manifest.text()));
}

async function readPackageConfig(allowPreview: boolean) {
  const previews = allowPreview ? await installedPreviews() : new Map<string, string>();
  const metadata = z
    .object({
      private: z.literal(true),
      dependencies: z.strictObject({
        stitchkit: dependencySpec('stitchkit', previews),
        zod: dependencySpec('zod', previews),
      }),
      sdk: sdkDeclaration,
    })
    .parse(await Bun.file(join(root, 'package.json')).json());
  const allowPrerelease = allowPreview
    ? peerNames.filter((name) => metadata.dependencies[name].includes(':'))
    : [];
  return { sdk: metadata.sdk, allowPrerelease };
}

export async function sdkMetadata(options: { allowPreview?: boolean } = {}) {
  return (await readPackageConfig(options.allowPreview ?? false)).sdk;
}

/**
 * A build with an archive of StitchKit from this repository needs `allowPreview`. Its result tells about the
 * archive, because a new SDK may be published only against a published StitchKit.
 */
export async function packageSdk(
  outDir: string | undefined,
  devVersion?: string,
  allowPreview = outDir === undefined || devVersion !== undefined,
) {
  const { sdk, allowPrerelease } = await readPackageConfig(allowPreview);
  const version = devVersion ?? sdk.version;
  const runtime = z
    .object({ engines })
    .parse(await Bun.file(peerManifest('stitchkit')).json());
  const work = await mkdtemp(join(tmpdir(), 'stitchgram-sdk-'));
  try {
    const built = await buildClientPackage({
      name: sdkName,
      version,
      entries,
      tsconfig: join(root, 'tsconfig.json'),
      peerDependencies: sdk.peerDependencies,
      forbiddenModules,
      runtime: 'node',
      outDir: work,
      manifest: {
        // A build for this computer must not reach a registry by accident.
        ...(devVersion === undefined
          ? { publishConfig: { access: 'public' } }
          : { private: true }),
        description:
          'Typed StitchGram clients for account operations and scoped bot tests.',
        repository: { type: 'git', url: `git+${home}.git`, directory: 'packages/shared' },
        homepage: `${home}/blob/main/docs/architecture/sdk.md`,
        bugs: `${home}/issues`,
        keywords: ['telegram', 'sdk', 'typescript', 'mcp', 'agents'],
        engines: runtime.engines,
        license: 'MIT',
      },
      files: { LICENSE: join(repoRoot, 'LICENSE'), 'README.md': join(root, 'README.md') },
      proof: {
        browserEntries,
        typecheck: [join(root, 'scripts/sdk-consumer-probe.ts')],
        exports: requiredExports,
        ...(allowPrerelease.length > 0 ? { allowPrerelease } : {}),
      },
    });
    const bytes = await readFile(built.tarball);
    if (
      bytes.byteLength !== built.bytes ||
      Bun.SHA256.hash(bytes, 'hex') !== built.sha256
    ) {
      throw new Error('SDK archive changed after verification');
    }
    deepStrictEqual(
      built.proof.browser,
      {
        entries: Object.keys(entries),
        target: 'browser',
        execution: 'node:vm',
      },
      'Missing installed browser entry proof',
    );
    const metadata = await checkArchive(built, bytes);
    deepStrictEqual(metadata.peerDependencies, sdk.peerDependencies);
    deepStrictEqual(metadata.engines, runtime.engines);
    if ((metadata.private === true) === (metadata.publishConfig !== undefined))
      throw new Error('The SDK must be either private or public');
    if (metadata.version !== version) {
      throw new Error('SDK archive version differs from the source package');
    }
    const report = {
      name: metadata.name,
      version: metadata.version,
      archive: basename(built.tarball),
      sha256: built.sha256,
      bytes: built.bytes,
      ...metadata.engines,
    };
    if (outDir) {
      await mkdir(outDir, { recursive: true });
      const tarball = join(outDir, report.archive);
      await writeFileAtomic(tarball, bytes);
      await writeFileAtomic(`${tarball}.sha256`, `${report.sha256}  ${report.archive}\n`);
      await writeFileAtomic(
        `${tarball}.manifest.json`,
        `${JSON.stringify(report, null, 2)}\n`,
      );
    }
    return {
      ...report,
      private: metadata.private === true,
      builtWithPreview: allowPrerelease.length > 0,
      tarball: outDir ? join(outDir, report.archive) : null,
      verified: true,
      bundledModules: built.modules.length,
      exports: built.exports,
      proof: built.proof,
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function outputDirectory(args: readonly string[]) {
  if (!args.length) return resolve(root, '../../dist/sdk');
  const [flag, dir] = args;
  if (args.length === 1 && flag === '--verify') return undefined;
  if (args.length === 2 && flag === '--out-dir' && dir && !dir.startsWith('-')) {
    return resolve(dir);
  }
  throw new Error('Usage: bun scripts/package-sdk.ts [--verify | --out-dir <directory>]');
}

if (import.meta.main) {
  const report = await packageSdk(outputDirectory(Bun.argv.slice(2)));
  console.log(JSON.stringify(report, null, 2));
}
