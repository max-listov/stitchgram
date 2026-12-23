import { afterAll, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopbackPeerOf } from 'stitchkit/server';
import { APP } from '../macos/app/identity';
import { expectedTeam, onceKnown, type TeamSources } from '../macos/team';
import { runsInstalledApp } from './owner-app';

const mac = process.platform === 'darwin';
const OTHER_TEAM = 'ABCDE12345';
// Bare files, not bundles: macOS shows the user a "damaged" alert for an unsealed .app.
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'stitchgram-owner-app-')));
afterAll(() => rmSync(folder, { recursive: true }));

/** The file at the app's path calls a server, which asks whether the caller is the app of this team. */
async function ask(path: string, team: string): Promise<boolean> {
  const answer = Promise.withResolvers<boolean>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request, self) {
      const from = self.requestIP(request);
      const peer = from && loopbackPeerOf({ ...from, serverPort: self.port ?? 0 });
      try {
        if (!peer) throw new Error('The system named no caller');
        expect(
          await runsInstalledApp(peer, join(folder, 'elsewhere'), async () => team),
        ).toBe(false);
        answer.resolve(await runsInstalledApp(peer, path, async () => team));
      } catch (error) {
        answer.reject(error);
      }
      return new Response();
    },
  });
  const child = Bun.spawn([path, '-s', '--max-time', '10', server.url.href], {
    stdout: 'ignore',
  });
  try {
    const ended = child.exited.then((code) => {
      throw new Error(`The caller ended with ${code} and was not asked about`);
    });
    return await Promise.race([answer.promise, ended]);
  } finally {
    child.kill();
    await server.stop(true);
  }
}
/** A program with the bundle ID of the app. The identity `-` stands for no developer. */
async function signAsApp(path: string, identity: string): Promise<boolean> {
  copyFileSync('/usr/bin/curl', path);
  const sign = ['--force', '--timestamp=none', '--options', 'runtime'];
  const run = Bun.spawn(
    [
      '/usr/bin/codesign',
      ...sign,
      '--identifier',
      APP.bundleId,
      '--sign',
      identity,
      path,
    ],
    { stdout: 'ignore', stderr: 'ignore', timeout: 10_000 },
  );
  return (await run.exited) === 0;
}
const refused = {
  code: 'OWNER_APP_REQUIRED',
  message: expect.stringContaining('not signed by the same developer'),
};

test.if(mac)(
  "a program at the app's path that only claims the app's ID is refused",
  async () => {
    const path = join(folder, 'StitchGram');
    expect(await signAsApp(path, '-')).toBe(true);
    await expect(ask(path, OTHER_TEAM)).rejects.toMatchObject(refused);
  },
);

/** Signs with a Developer ID of this Mac. Without one, or when the keychain wants to ask the user, there is no file. */
const signed = mac
  ? await (async () => {
      const found = Bun.spawnSync([
        '/usr/bin/security',
        'find-identity',
        '-v',
        '-p',
        'codesigning',
      ]).stdout.toString();
      const [, identity, team] =
        /([0-9A-F]{40}) "Developer ID Application: .+ \(([A-Z0-9]{10})\)"/.exec(found) ??
        [];
      if (!identity || !team) return null;
      const path = join(folder, 'Signed');
      return (await signAsApp(path, identity)) ? { path, team } : null;
    })()
  : null;

test.if(signed !== null)(
  'the app of the same developer is accepted, and the app of another one is refused',
  async () => {
    if (!signed) return;
    expect(await ask(signed.path, signed.team)).toBe(true);
    await expect(ask(signed.path, OTHER_TEAM)).rejects.toMatchObject(refused);
  },
);

test('the expected developer comes from the program, and in a checkout from the launcher', async () => {
  const sources = (program: string | null, launcher: string | null): TeamSources => ({
    program: async () => program,
    launcher: async () => launcher,
  });
  const both = sources('PROGRAM123', 'LAUNCHER12');
  expect([await expectedTeam(true, both), await expectedTeam(false, both)]).toEqual([
    'PROGRAM123',
    'LAUNCHER12',
  ]);
  // codesign writes "not set" for an ad-hoc signature.
  for (const team of [null, 'not set', '', `X" or anchor apple`]) {
    await expect(expectedTeam(true, sources(team, 'LAUNCHER12'))).rejects.toMatchObject({
      code: 'OWNER_APP_REQUIRED',
      message: expect.stringContaining('no Developer ID signature'),
    });
    await expect(expectedTeam(false, sources('PROGRAM123', team))).rejects.toMatchObject({
      code: 'OWNER_APP_REQUIRED',
      message: expect.stringContaining('no signed launcher'),
    });
  }
  const missing = {
    ...both,
    launcher: async () => {
      throw new Error('no bundle');
    },
  };
  await expect(expectedTeam(false, missing)).rejects.toMatchObject({
    code: 'OWNER_APP_REQUIRED',
    cause: { message: 'no bundle' },
  });
});

test('the developer is read once, and a failure is read again', async () => {
  let reads = 0;
  const team = onceKnown(async () => {
    reads += 1;
    if (reads === 1) throw new Error('not yet');
    return OTHER_TEAM;
  });
  await expect(team()).rejects.toThrow('not yet');
  expect(await Promise.all([team(), team()])).toEqual([OTHER_TEAM, OTHER_TEAM]);
  expect([await team(), reads]).toEqual([OTHER_TEAM, 2]);
});
