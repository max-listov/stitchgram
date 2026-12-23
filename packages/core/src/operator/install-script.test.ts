import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { product } from '@stitchgram/shared/product';
import {
  PRODUCT_INSTALLER_EXIT,
  ProductDescriptionSchema,
  ProductInstallReportSchema,
  ProductReleaseManifestSchema,
  parseProductReleaseSums,
} from 'stitchkit/products';
import { repositoryRoot } from '../core/paths';
import { environment } from '../env';

// Every case starts several processes, and a busy computer needs seconds for that.
setDefaultTimeout(30_000);
const script = join(repositoryRoot, 'scripts', 'install.sh');
const name = `stitchgram-${process.platform}-${process.arch}`;
const { done, failed, refused, unverified } = PRODUCT_INSTALLER_EXIT;
let [home, server, files]: [
  string,
  ReturnType<typeof Bun.serve> | undefined,
  Record<string, string | Uint8Array<ArrayBuffer>>,
] = ['', undefined, {}];

/** Answers the questions of the installer and writes down every other command. `broken` cannot start the service. */
const program = (version: string, state = 'stopped', broken = false) => `#!/bin/sh
case "$*" in
  --version) echo "stitchgram ${version}" ;;
  "status --brief --json") echo '{"daemonVersion":"0.9.0","daemonState":"${state}","ownInstallation":true}' ;;
  "app status --json") echo '{ "installed": false }' ;;
  *) echo "${version} $*" >> "$HOME/calls"; ${broken ? 'exit 1' : ':'} ;;
esac
`;
const [own, other] = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const key = () => join(home, 'key.pem');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function release(version: string, text = program(version)) {
  const asset = (file: string, content: string) => ({
    name: file,
    platform: process.platform,
    arch: process.arch,
    kind: 'program',
    sha256: sha256(content),
    bytes: content.length,
  });
  const manifest = JSON.stringify(
    ProductReleaseManifestSchema.parse({
      schema: 'stitch-release/1',
      tool: 'stitchgram',
      version,
      builtAt: '2026-01-01T00:00:00Z',
      requires: [{ tool: 'another', version: '9.9.9' }],
      assets: [asset(name, text), asset('install.sh', 'script')],
    }),
    null,
    2,
  );
  const sums = `${sha256(text)}  ${name}\n${sha256('script')}  install.sh\n${sha256(manifest)}  manifest.json\n`;
  expect(parseProductReleaseSums(sums).size).toBe(3);
  files = {
    SHA256SUMS: sums,
    'manifest.json': manifest,
    [name]: text,
    'install.sh': 'script',
    'SHA256SUMS.sig': new Uint8Array(sign(null, Buffer.from(sums), own.privateKey)),
  };
}
async function run(
  args: string[] = [],
  address = `http://127.0.0.1:${server?.port}`,
  path = environment.PATH ?? '/usr/bin:/bin',
) {
  const child = Bun.spawn(
    [
      '/bin/sh',
      script,
      ...(args.includes('--release-key')
        ? args.filter((arg) => arg !== '--release-key')
        : ['--pubkey', key(), ...args]),
    ],
    {
      env: { PATH: path, HOME: home, STITCHGRAM_RELEASE: address },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [output, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    output,
    errors,
    code,
    reason: errors.trimEnd().split('\n').at(-1)?.trim() ?? '',
  };
}
/** Installs from a folder. The address is not reachable, so a request would fail the test. */
async function fromFolder(options: { path?: string } | string = {}, ...rest: string[]) {
  const [{ path }, args]: [{ path?: string }, string[]] =
    typeof options === 'string' ? [{}, [options, ...rest]] : [options, rest];
  const set = join(home, 'set');
  rmSync(set, { recursive: true, force: true });
  mkdirSync(set);
  for (const [file, content] of Object.entries(files))
    writeFileSync(join(set, file), content);
  return run(['--from', set, '--json', ...args], 'https://127.0.0.1:1', path);
}
const folder = () => join(home, '.local', 'bin');
const installed = () => readFileSync(join(folder(), 'stitchgram'), 'utf8');
const calls = () =>
  existsSync(join(home, 'calls'))
    ? readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
    : [];
const reported = (output: string) => ProductInstallReportSchema.parse(JSON.parse(output));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stitchgram-install-'));
  writeFileSync(key(), own.publicKey.export({ type: 'spki', format: 'pem' }));
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const body = files[new URL(request.url).pathname.slice(1)];
      return new Response(body ?? '', { status: body === undefined ? 404 : 200 });
    },
  });
});
afterEach(async () => {
  await server?.stop(true);
  rmSync(home, { recursive: true, force: true });
});

test('a download writes one file, tells how to continue and is replaced on the next run', async () => {
  release('1.0.0');
  const first = await run();
  expect(first).toMatchObject({ code: done, errors: '' });
  expect(first.output).toContain('Installed stitchgram 1.0.0');
  expect(first.output).toContain(`${join(folder(), 'stitchgram')} setup`);
  release('1.0.1');
  expect((await run()).output).toContain('Installed stitchgram 1.0.1');
  expect(readdirSync(folder())).toEqual(['stitchgram']);
});

test('a folder installs, updates, repeats and refuses an older version without the setup', async () => {
  release('1.9.0');
  const first = await fromFolder();
  expect(first.code).toBe(done);
  expect(reported(first.output)).toEqual({
    tool: 'stitchgram',
    action: 'installed',
    fromVersion: null,
    toVersion: '1.9.0',
  });
  release('1.10.0');
  expect(reported((await fromFolder()).output)).toEqual({
    tool: 'stitchgram',
    action: 'updated',
    fromVersion: '1.9.0',
    toVersion: '1.10.0',
  });
  expect(reported((await fromFolder()).output)).toEqual({
    tool: 'stitchgram',
    action: 'noop',
    fromVersion: '1.10.0',
    toVersion: '1.10.0',
  });
  release('1.9.0');
  expect(await fromFolder()).toMatchObject({
    code: refused,
    output: '',
    reason: expect.stringContaining('older version 1.9.0'),
  });
  expect(installed()).toBe(program('1.10.0'));
  expect(calls()).toEqual([]);
  expect(readdirSync(folder())).toEqual(['stitchgram']);
});

test('a changed or missing file changes nothing', async () => {
  release('1.0.0');
  await fromFolder();
  for (const [file, content, reason] of [
    [name, `${program('1.0.1')}# changed`, 'does not match its checksum'],
    ['manifest.json', '{}', 'does not match its checksum'],
    ['install.sh', 'script # changed', 'install.sh does not match its checksum'],
    ['install.sh', undefined, 'no readable install.sh'],
    ['SHA256SUMS', '', 'signature of the release does not match'],
    [name, undefined, `no readable ${name}`],
  ] as const) {
    release('1.0.1');
    if (content === undefined) delete files[file];
    else files[file] = content;
    expect(await fromFolder()).toMatchObject({
      code: unverified,
      output: '',
      reason: expect.stringContaining(reason),
    });
  }
  delete files['manifest.json'];
  expect(await run()).toMatchObject({
    code: unverified,
    reason: expect.stringContaining('The download failed'),
  });
  expect(installed()).toBe(program('1.0.0'));
  expect(readdirSync(folder())).toEqual(['stitchgram']);
});

test('the requested version, the manifest and the program must agree', async () => {
  release('1.0.0');
  expect(await fromFolder('--version', '1.0.1')).toMatchObject({
    code: unverified,
    reason: expect.stringContaining('not 1.0.1'),
  });
  release('1.0.0', program('1.0.2'));
  expect(await fromFolder()).toMatchObject({
    code: unverified,
    reason: expect.stringContaining('stitchgram 1.0.2, not 1.0.0'),
  });
  expect(readdirSync(folder())).toEqual([]);
  expect(await run(['--version', 'latest'])).toMatchObject({ code: failed });
  expect(await run(['--unknown'])).toMatchObject({
    code: failed,
    reason: expect.stringContaining('Unknown option'),
  });
});

const signed = (by: typeof own, text = String(files.SHA256SUMS)) =>
  sign(null, Buffer.from(text), by.privateKey);
const signatures: [string, () => Buffer[], number][] = [
  ['its own', () => [signed(own)], done],
  ['its own after another', () => [signed(other), signed(own)], done],
  ['its own before another', () => [signed(own), signed(other)], done],
  ['another key', () => [signed(other)], unverified],
  ['another key twice', () => [signed(other), signed(other)], unverified],
  [
    'its own with one changed bit',
    () => [Buffer.from(signed(own).map((byte, at) => (at === 40 ? byte ^ 1 : byte)))],
    unverified,
  ],
  ['its own for another list', () => [signed(own, 'another list')], unverified],
  ['its own without the last byte', () => [signed(own).subarray(0, 63)], unverified],
  ['its own three times', () => [signed(own), signed(own), signed(own)], unverified],
  ['an empty file', () => [], unverified],
];
const systemPath = '/usr/bin:/bin:/usr/sbin:/sbin';
// The PATH of a new Mac has no OpenSSL 3, so there the check runs in Perl.
for (const path of new Set([environment.PATH ?? systemPath, systemPath])) {
  const tools = path === systemPath ? 'system tools' : 'current PATH';
  test.each(signatures)(`signature with ${tools}: %s`, async (_name, parts, code) => {
    release('1.0.0');
    files['SHA256SUMS.sig'] = new Uint8Array(Buffer.concat(parts()));
    expect((await fromFolder({ path })).code).toBe(code);
    expect(existsSync(join(folder(), 'stitchgram'))).toBe(code === done);
  });
}

test('a release without a signature is refused', async () => {
  release('1.0.0');
  delete files['SHA256SUMS.sig'];
  expect(await fromFolder()).toMatchObject({
    code: unverified,
    reason: expect.stringContaining('SHA256SUMS.sig'),
  });
  expect(existsSync(join(folder(), 'stitchgram'))).toBe(false);
});

test('without another key the script accepts only the key of the product', async () => {
  const { publicKeys } = ProductDescriptionSchema.parse(product);
  // While the key changes, the product names two, and the script has the new one.
  const pem = Object.values(publicKeys).at(-1) ?? '';
  expect(readFileSync(script, 'utf8')).toContain(`\nrelease_key=${pem.split('\n')[1]}\n`);
  release('1.0.0');
  expect(await fromFolder('--release-key')).toMatchObject({
    code: unverified,
    reason: expect.stringContaining('does not match the key'),
  });
  expect(existsSync(join(folder(), 'stitchgram'))).toBe(false);
});

test('a running service continues with the new version, or the previous one returns', async () => {
  release('1.0.0');
  await fromFolder();
  release('1.0.1', program('1.0.1', 'running'));
  expect((await fromFolder()).code).toBe(done);
  expect(calls()).toEqual(['1.0.1 service start']);
  release('1.0.2', program('1.0.2', 'running', true));
  expect(await fromFolder()).toMatchObject({
    code: failed,
    output: '',
    reason: expect.stringContaining('The previous version is back and runs'),
  });
  expect(calls().slice(1)).toEqual(['1.0.2 service start', '1.0.1 service start']);
  expect(installed()).toBe(program('1.0.1', 'running'));
  expect(readdirSync(folder())).toEqual(['stitchgram']);
});

test('a second installation is refused, and the lock of an ended one is not', async () => {
  release('1.0.0');
  mkdirSync(folder(), { recursive: true });
  const lock = join(folder(), '.stitchgram-install.lock');
  symlinkSync(String(process.pid), lock);
  expect(await fromFolder()).toMatchObject({
    code: refused,
    reason: expect.stringContaining('Another installation'),
  });
  expect(readdirSync(folder())).toEqual(['.stitchgram-install.lock']);
  rmSync(lock);
  const ended = Bun.spawn(['/usr/bin/true']);
  await ended.exited;
  symlinkSync(String(ended.pid), lock);
  expect((await fromFolder()).code).toBe(done);
  expect(readdirSync(folder())).toEqual(['stitchgram']);
});

test('two installations that meet the lock of an ended one do not run together', async () => {
  release('1.4.0', program('1.4.0').replace('#!/bin/sh\n', '#!/bin/sh\nsleep 0.5\n'));
  mkdirSync(folder(), { recursive: true });
  const ended = Bun.spawn(['true']);
  await ended.exited;
  symlinkSync(String(ended.pid), join(folder(), '.stitchgram-install.lock'));
  // Every removal is slow here, so the second run judges the old lock before the first one has replaced it.
  const slow = join(home, 'slow');
  mkdirSync(slow);
  writeFileSync(join(slow, 'rm'), '#!/bin/sh\nsleep 0.3\nexec /bin/rm "$@"\n', {
    mode: 0o755,
  });
  const path = `${slow}:${environment.PATH}`;
  const set = join(home, 'set');
  mkdirSync(set);
  for (const [file, content] of Object.entries(files))
    writeFileSync(join(set, file), content);
  const start = () => run(['--from', set, '--json'], undefined, path);
  const first = start();
  await Bun.sleep(100);
  const results = await Promise.all([first, start()]);
  expect(results.map((result) => result.code).toSorted()).toEqual([done, refused]);
  expect(readdirSync(folder())).toEqual(['stitchgram']);
});

test('a folder may leave out the programs for other computers, and a damaged one is refused', async () => {
  release('1.0.0');
  const sums = `${files.SHA256SUMS}${sha256('other')}  stitchgram-other-arch\n`;
  files = {
    ...files,
    SHA256SUMS: sums,
    'SHA256SUMS.sig': new Uint8Array(sign(null, Buffer.from(sums), own.privateKey)),
  };
  const complete = files;
  files = { ...complete, 'stitchgram-other-arch': 'damaged' };
  expect(await fromFolder()).toMatchObject({
    code: unverified,
    reason: expect.stringContaining('stitchgram-other-arch does not match'),
  });
  const { [name]: _, ...withoutOwn } = complete;
  files = withoutOwn;
  expect(await fromFolder()).toMatchObject({
    code: unverified,
    reason: expect.stringContaining(`no readable ${name}`),
  });
  files = complete;
  expect((await fromFolder()).code).toBe(done);
});

test('a folder that cannot be written is named', async () => {
  release('1.0.0');
  mkdirSync(folder(), { recursive: true });
  chmodSync(folder(), 0o500);
  expect(await fromFolder()).toMatchObject({
    code: failed,
    reason: expect.stringContaining('not writable'),
  });
  chmodSync(folder(), 0o700);
  expect(readdirSync(folder())).toEqual([]);
});

test('an unprotected address is refused before the first request', async () => {
  expect(await run([], 'http://example.com')).toMatchObject({
    code: refused,
    reason: expect.stringContaining('https://'),
  });
  expect(existsSync(folder())).toBe(false);
});
