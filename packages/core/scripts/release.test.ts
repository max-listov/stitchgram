import { afterAll, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  refuseBuildPath,
  sealInstallableRelease,
  verifyInstallableRelease,
} from 'stitchdevkit/release/installable';
import { runTextCommand } from 'stitchkit/process';
import { ProductBriefStatusSchema } from 'stitchkit/products';
import { repositoryRoot } from '../src/core/paths';
import { compileCli } from './compile-cli';
import { installer, product, release } from './installer';
import { licenses } from './licenses';
import { missingMachine } from './release-run';
import { requireFreeOrSame, requirePublishedPeers, sdkSubject } from './sdk-release';

const root = mkdtempSync(join(tmpdir(), 'stitchgram-release-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = (name: string) => {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return path;
};

test('the program does not name the computer of the build, and its licenses are complete', async () => {
  const outfile = join(folder('program'), 'stitchgram');
  const inputs = await compileCli({ outfile, release: true });
  const status = await runTextCommand({
    executable: outfile,
    args: ['status', '--brief', '--json'],
    env: { HOME: folder('empty home') },
    timeoutMs: 20_000,
  });
  expect(ProductBriefStatusSchema.parse(JSON.parse(status.stdout))).toMatchObject({
    tool: 'stitchgram',
    build: {
      kind: 'release',
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
      at: expect.any(String),
    },
    servers: [],
    mcp: [],
  });
  await refuseBuildPath({ path: outfile, folders: [homedir(), repositoryRoot] });
  const text = await licenses(inputs);
  for (const name of [
    'StitchGram (MIT)',
    'teleproto ',
    'imurmurhash ',
    'big-integer ',
    '@lobehub/icons-static-svg ',
    `Bun ${Bun.version}`,
    'JavaScriptCore',
  ])
    expect(text).toContain(name);
}, 60_000);

test('the signature of a release covers its SDK and its licenses', async () => {
  const set = folder('sealed');
  for (const system of installer.systems)
    writeFileSync(join(set, installer.program.replace('{system}', system)), system);
  for (const { name } of release.assets) writeFileSync(join(set, name), 'fixture');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signed = {
    ...product,
    publicKeys: { fixture: publicKey.export({ type: 'spki', format: 'pem' }).toString() },
  };
  const { manifest } = await sealInstallableRelease({
    folder: set,
    installer: { ...installer, product: signed },
    release,
    privateKeys: [privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
  });
  const kinds = manifest.assets.map(({ kind }) => kind);
  expect(kinds.filter((kind) => kind === 'program')).toHaveLength(4);
  expect(kinds).toEqual(expect.arrayContaining(['sdk', 'licenses']));
  await verifyInstallableRelease({ folder: set, product: signed });
  await expect(verifyInstallableRelease({ folder: set, product })).rejects.toThrow();
  for (const { name } of release.assets) {
    writeFileSync(join(set, name), 'changed');
    await expect(
      verifyInstallableRelease({ folder: set, product: signed }),
    ).rejects.toThrow();
    writeFileSync(join(set, name), 'fixture');
  }
  await verifyInstallableRelease({ folder: set, product: signed });
});

test('npm gets only the public archive of its own version, and an occupied version only with the same bytes', async () => {
  const set = folder('sdk');
  const manifest = {
    name: '@stitchgram/sdk',
    version: '1.2.3',
    publishConfig: { access: 'public' },
  };
  const pack = async (name: string, value: object) =>
    void (await Bun.write(
      join(set, name),
      await new Bun.Archive(
        { 'package/package.json': JSON.stringify(value) },
        { compress: 'gzip' },
      ).bytes(),
    ));
  await expect(sdkSubject(set)).rejects.toThrow('exactly one');
  for (const wrong of [
    { ...manifest, private: true },
    { ...manifest, name: 'another' },
    { ...manifest, publishConfig: undefined },
    { ...manifest, version: '1.2.4' },
  ]) {
    await pack('stitchgram-sdk-1.2.3.tgz', wrong);
    await expect(sdkSubject(set)).rejects.toThrow();
  }
  await pack('stitchgram-sdk-1.2.3.tgz', manifest);
  const subject = await sdkSubject(set);
  expect(subject).toMatchObject({ name: '@stitchgram/sdk', version: '1.2.3' });

  const registry = (bytes: Uint8Array | null) => async (url: string | URL) => {
    if (!bytes) return new Response('{}', { status: 404 });
    if (String(url).endsWith('.tgz')) return new Response(new Uint8Array(bytes));
    const integrity = `sha512-${new Bun.CryptoHasher('sha512').update(bytes).digest('base64')}`;
    return Response.json({
      name: subject.name,
      version: subject.version,
      dist: {
        integrity,
        tarball: 'https://registry.npmjs.org/@stitchgram/sdk/-/sdk-1.2.3.tgz',
      },
    });
  };
  expect(await requireFreeOrSame(subject, registry(null))).toBe('new');
  expect(
    await requireFreeOrSame(
      subject,
      registry(await Bun.file(subject.archivePath).bytes()),
    ),
  ).toBe('published');
  await expect(
    requireFreeOrSame(subject, registry(new Uint8Array([1, 2, 3]))),
  ).rejects.toThrow('Raise sdk.version');
});

test('only a release without a machine is repeated', () => {
  const lost =
    'The job was not acquired by Runner of type hosted even after multiple attempts';
  const state = (...conclusions: string[]) => ({
    status: 'completed',
    conclusion: 'failure',
    jobs: conclusions.map((conclusion) => ({
      name: 'build',
      status: 'completed',
      conclusion,
    })),
  });
  expect(missingMachine(state('success', 'cancelled'), lost)).toBe(true);
  expect(missingMachine(state('failure', 'cancelled'), lost)).toBe(false);
  expect(missingMachine(state('success', 'cancelled'), 'Cancelled by a person')).toBe(
    false,
  );
});

test('a new SDK needs a published StitchKit, a published one does not change', () => {
  expect(() => requirePublishedPeers('new', true)).toThrow('Publish StitchKit first');
  expect(() => requirePublishedPeers('new', false)).not.toThrow();
  expect(() => requirePublishedPeers('published', true)).not.toThrow();
});
