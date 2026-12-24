import { afterAll, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { product } from '@stitchgram/shared/product';
import {
  sealInstallableRelease,
  verifyInstallableRelease,
} from 'stitchdevkit/release/installable';
import { refuseBuildPath } from './build-path';
import { compileCli } from './compile-cli';
import { releaseLicenses } from './licenses';
import { notaryKey } from './notarize';
import { LICENSES, programName, releaseAssets, systems } from './release-files';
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
  const inputs = await compileCli({ outfile });
  expect(() => refuseBuildPath(outfile)).not.toThrow();
  const text = releaseLicenses(inputs);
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

test('a path of the build is found in both encodings, in a program and deep in an app', () => {
  const secret = '/srv/fixture-builder/work';
  for (const encoding of ['utf8', 'utf16le'] as const) {
    const app = folder(`${encoding}.app/Contents/MacOS`);
    const program = join(app, 'program');
    writeFileSync(
      program,
      Buffer.concat([
        Buffer.from([0, 1, 2]),
        Buffer.from(`x${secret}/file.js`, encoding),
        Buffer.from([0]),
      ]),
    );
    expect(() => refuseBuildPath(program, [secret])).toThrow(
      'contains a path of this computer',
    );
    expect(() => refuseBuildPath(join(root, `${encoding}.app`), [secret])).toThrow(
      'contains a path of this computer',
    );
    expect(() => refuseBuildPath(program, ['/srv/someone-else'])).not.toThrow();
  }
});

test('a package without a license text stops the release', () => {
  const silent = folder('node_modules/silent');
  writeFileSync(
    join(silent, 'package.json'),
    JSON.stringify({ name: 'silent', version: '1.0.0', license: 'MIT' }),
  );
  expect(() => releaseLicenses([join(silent, 'index.js')])).toThrow(
    'silent 1.0.0 has no license text',
  );
  writeFileSync(join(silent, 'LICENSE'), 'The text of the license');
  expect(releaseLicenses([join(silent, 'index.js')])).toContain(
    'The text of the license',
  );
});

test('the notary key is complete or absent', () => {
  expect(notaryKey({})).toBeNull();
  expect(() => notaryKey({ STITCHGRAM_NOTARY_KEY: '/key.p8' })).toThrow('together');
  expect(
    notaryKey({
      STITCHGRAM_NOTARY_KEY: '/key.p8',
      STITCHGRAM_NOTARY_KEY_ID: 'id',
      STITCHGRAM_NOTARY_ISSUER: 'issuer',
    }),
  ).toEqual({ keyPath: '/key.p8', keyId: 'id', issuer: 'issuer' });
});

test('a complete release has the programs of every system', () => {
  const set = folder('set');
  expect(() => releaseAssets(set, false)).toThrow('0 of 4');
  const [first, ...others] = systems;
  if (!first) throw new Error('no systems');
  writeFileSync(join(set, programName(first)), '');
  expect(() => releaseAssets(set, false)).toThrow('0 SDK');
  writeFileSync(join(set, 'stitchgram-sdk-1.2.3.tgz'), '');
  expect(releaseAssets(set, false).map(({ name, kind }) => [name, kind])).toEqual([
    [programName(first), 'program'],
    ['stitchgram-sdk-1.2.3.tgz', 'sdk'],
    [LICENSES, 'licenses'],
  ]);
  expect(() => releaseAssets(set, true)).toThrow('1 of 4');
  for (const target of others) writeFileSync(join(set, programName(target)), '');
  expect(releaseAssets(set, true)).toHaveLength(6);
  writeFileSync(join(set, 'stitchgram-sdk-1.2.4.tgz'), '');
  expect(() => releaseAssets(set, true)).toThrow('2 SDK');
});

test('the signature of a release covers its SDK', async () => {
  const set = folder('sealed');
  for (const target of systems)
    writeFileSync(join(set, programName(target)), programName(target));
  const sdk = join(set, 'stitchgram-sdk-1.2.3.tgz');
  for (const file of [sdk, join(set, LICENSES), join(set, 'install.sh')])
    writeFileSync(file, 'fixture');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signed = {
    ...product,
    publicKeys: { fixture: publicKey.export({ type: 'spki', format: 'pem' }).toString() },
  };
  await sealInstallableRelease({
    folder: set,
    product: signed,
    release: { version: '1.2.3', assets: releaseAssets(set, true) },
    privateKeys: [privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()],
  });
  await verifyInstallableRelease({ folder: set, product: signed });
  await expect(verifyInstallableRelease({ folder: set, product })).rejects.toThrow();
  writeFileSync(sdk, 'changed');
  await expect(
    verifyInstallableRelease({ folder: set, product: signed }),
  ).rejects.toThrow();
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
