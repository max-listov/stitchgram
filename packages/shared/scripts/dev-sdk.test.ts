import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectDevSdkStatus } from 'stitchdevkit/dev-sdk';
import { buildDevSdk, devSdkStatus, sdkHash } from './dev-sdk';
import { sdkMetadata, sdkName } from './package-sdk';

test('type-only and packaging changes invalidate the SDK cache, test edits do not', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-inputs-'));
  try {
    for (const file of ['package.json', 'tsconfig.json'])
      await Bun.write(join(dir, file), '{}');
    const path = join(dir, 'src/schemas/fixture.ts');
    await Bun.write(path, 'export type Grant = number;');
    const first = await sdkHash(dir);
    await Bun.write(join(dir, 'src/fixture.test.ts'), 'export {};');
    expect(await sdkHash(dir)).toBe(first);
    await Bun.write(path, 'export type Grant = string;');
    const next = await sdkHash(dir);
    expect(next).not.toBe(first);
    await Bun.write(join(dir, 'scripts/package-sdk.ts'), 'export {};');
    expect(await sdkHash(dir)).not.toBe(next);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an edit while the SDK is packed publishes nothing', async () => {
  const sdkDir = await mkdtemp(join(tmpdir(), 'stitchgram-sdk-'));
  try {
    const reads = ['a', 'b'].map((digit) => digit.repeat(64));
    await expect(buildDevSdk(sdkDir, async () => reads.shift() ?? '')).rejects.toThrow(
      'inputs changed',
    );
    expect((await devSdkStatus(sdkDir)).state).toBe('absent');
  } finally {
    await rm(sdkDir, { recursive: true, force: true });
  }
}, 60_000);

test('a private dev archive is reusable only while its inputs and bytes match', async () => {
  const sdkDir = await mkdtemp(join(tmpdir(), 'stitchgram-sdk-'));
  try {
    expect((await devSdkStatus(sdkDir)).state).toBe('absent');
    const { manifest, reused } = await buildDevSdk(sdkDir);
    expect(reused).toBe(false);
    const sdk = await sdkMetadata({ allowPreview: true });
    expect(manifest.devVersion).toBe(
      `${sdk.version}-dev.s${manifest.sdkContentHash.slice(0, 12)}`,
    );
    const files = await new Bun.Archive(await Bun.file(manifest.tarball).bytes()).files();
    expect(await files.get('package/package.json')?.json()).toMatchObject({
      name: sdkName,
      version: manifest.devVersion,
      private: true,
      peerDependencies: sdk.peerDependencies,
    });
    expect(await devSdkStatus(sdkDir)).toMatchObject({
      state: 'current',
      matchesSource: true,
    });
    expect(await buildDevSdk(sdkDir)).toMatchObject({ reused: true, manifest });
    const stale = await inspectDevSdkStatus({
      sdkDir,
      expectedPackage: sdkName,
      currentSourceHash: '0'.repeat(64),
    });
    expect(stale).toMatchObject({ state: 'stale', matchesSource: false });
    await Bun.write(manifest.tarball, 'corrupted fixture');
    expect((await devSdkStatus(sdkDir)).state).toBe('broken');
  } finally {
    await rm(sdkDir, { recursive: true, force: true });
  }
}, 60_000);
