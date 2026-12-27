#!/usr/bin/env bun
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  buildClientPackage,
  type ClientPackageOptions,
  checkClientPackage,
} from 'stitchkit/files/packaging';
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
function peerManifest(peer: string) {
  return Bun.resolveSync(`${peer}/package.json`, root);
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

interface SdkBuild {
  /** A build for this computer has its own version and is private. */
  devVersion?: string;
  /** Accept an archive of StitchKit from this repository. */
  allowPreview: boolean;
}

/** What StitchKit builds and proves. */
async function describeSdk({ devVersion, allowPreview }: SdkBuild) {
  const { sdk, allowPrerelease } = await readPackageConfig(allowPreview);
  const runtime = z
    .object({ engines })
    .parse(await Bun.file(peerManifest('stitchkit')).json());
  return {
    name: sdkName,
    version: devVersion ?? sdk.version,
    entries,
    tsconfig: join(root, 'tsconfig.json'),
    peerDependencies: sdk.peerDependencies,
    forbiddenModules,
    runtime: 'node',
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
  } satisfies Omit<ClientPackageOptions, 'outDir'>;
}

/**
 * Leaves the proven archive in `outDir`. The result tells about an archive of StitchKit, because a new SDK
 * may be published only against a published StitchKit.
 */
export async function packageSdk(outDir: string, build: SdkBuild) {
  const described = await describeSdk(build);
  const { modules, files, ...built } = await buildClientPackage({ ...described, outDir });
  return {
    name: described.name,
    version: described.version,
    ...built,
    files: files.length,
    bundledModules: modules.length,
    builtWithPreview: 'allowPrerelease' in described.proof,
  };
}

/** The same proof without an archive. */
async function verifySdk() {
  const described = await describeSdk({ allowPreview: true });
  const { modules, files, ...checked } = await checkClientPackage(described);
  return {
    name: described.name,
    version: described.version,
    ...checked,
    files: files.length,
    bundledModules: modules.length,
  };
}

function run(args: readonly string[]) {
  const [flag, dir] = args;
  if (args.length === 1 && flag === '--verify') return verifySdk();
  if (!args.length)
    return packageSdk(resolve(root, '../../dist/sdk'), { allowPreview: false });
  if (args.length === 2 && flag === '--out-dir' && dir && !dir.startsWith('-'))
    return packageSdk(resolve(dir), { allowPreview: false });
  throw new Error('Usage: bun scripts/package-sdk.ts [--verify | --out-dir <directory>]');
}

if (import.meta.main) console.log(JSON.stringify(await run(Bun.argv.slice(2)), null, 2));
