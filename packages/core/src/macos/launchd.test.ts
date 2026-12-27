import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readLaunchdPlist } from 'stitchkit/service-host';
import { createTestMac, type TestMac } from 'stitchkit/testing/macos';
import { stateRoot } from '../core/paths';
import { defaultBundlePaths, PROGRAM_ID, PROGRAM_VARIABLE, SERVE } from './bundle';
import { type MacInstallation, macServiceManager } from './launchd';

const mac = test.if(process.platform === 'darwin');
const FREE_PORT = 39_482;
let home = '';
let system: TestMac;
let answers = true;
const TEAM = 'TEAM123456';
const CHILD = 4242;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'stitchgram-launchd-')));
  system = createTestMac({ team: TEAM });
  // The launcher runs the program as its child.
  system.started = ({ program: launcher, args: [command = ''], pid }) => {
    if (launcher !== launcherPath() || pid === null) return;
    const signature = { identifier: PROGRAM_ID, team: TEAM, runtime: true };
    system.processes.set(CHILD, { command, parent: pid, signature });
  };
  system.stopped = () => void system.processes.delete(CHILD);
  answers = true;
  build();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** What the installer puts where the program stands. */
function build(script = '#!/bin/sh\n') {
  writeFileSync(program(), script, { mode: 0o755 });
  system.sign(program(), { identifier: PROGRAM_ID });
}
const agent = (label = 'com.stitchgram.service') =>
  join(home, 'Library', 'LaunchAgents', `${label}.plist`);
const launcherPath = () => defaultBundlePaths(home).launcherPath;
const libexec = () => join(home, '.local', 'libexec', 'StitchGram Service.app');
const program = () => join(home, 'stitchgram');
const servicePath = () => defaultBundlePaths(home).servicePath;

/** StitchKit reads in the launcher what it starts the program with. */
const LAUNCHER = `#!/bin/sh\n# stitchkit-launcher-v1:${JSON.stringify({
  commands: [SERVE],
  programs: [PROGRAM_ID],
  variables: [PROGRAM_VARIABLE],
  directory: 'own',
})}\0`;

/** Puts the app where the service has it. */
const parts = (): NonNullable<MacInstallation['parts']> => ({
  team: async () => TEAM,
  async app(bundlePath) {
    const path = join(bundlePath, 'Contents', 'MacOS', 'stitchgram-launcher');
    if (existsSync(path)) return { state: 'current' };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, LAUNCHER, { mode: 0o755 });
    writeFileSync(
      join(bundlePath, 'Contents', 'Info.plist'),
      `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.stitchgram.service</string><key>CFBundleExecutable</key><string>stitchgram-launcher</string></dict></plist>`,
    );
    system.sign(bundlePath, { identifier: 'com.stitchgram.service' });
    return { state: 'installed' };
  },
});

/** The installed program of a Mac in a temporary folder. It was built without the app of the service. */
const installed = (changes: Partial<MacInstallation> = {}) =>
  macServiceManager({
    program: program(),
    parts: null,
    earlier: [],
    home,
    port: () => FREE_PORT,
    ready: async () => {
      if (!answers) throw new Error('HTTP 503');
      return 'current';
    },
    readyTimeoutMs: 300,
    system,
    ...changes,
  });
/** The program of a release, which carries the app of the service. */
const released = () => installed({ parts: parts() });
/** A checkout brings the program as well, and puts it where a release has it. */
const checkout = () =>
  installed({
    parts: {
      ...parts(),
      async program() {
        build();
        return { state: 'installed' };
      },
    },
  });
/** Another program of the same Mac, with the same app around its service. */
const other = () => installed({ program: join(home, 'other'), parts: parts() });
/** Which installation the service belongs to. Earlier versions did not write it. */
const NAMED = /\s*<key>STITCHKIT_SERVICE_INSTALLATION<\/key>\s*<string>[^<]*<\/string>/;
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'accepted',
    (error) => error.code ?? error.message,
  );

mac(
  'a program without the app is its own service, and an update starts the new one',
  async () => {
    expect(await installed().install()).toMatchObject({
      action: 'installed',
      running: true,
    });
    const plist = await readLaunchdPlist({ path: agent() });
    expect(plist).toMatchObject({
      Label: 'com.stitchgram.service',
      ProgramArguments: [join(home, 'stitchgram'), 'serve'],
      WorkingDirectory: stateRoot,
      KeepAlive: true,
      RunAtLoad: true,
      ExitTimeOut: 25,
      StandardOutPath: join(home, '.local/state/stitchgram/service.log'),
      EnvironmentVariables: { HOME: home, STITCHGRAM_PROGRAM: program() },
    });
    expect(plist).not.toHaveProperty('AssociatedBundleIdentifiers');
    expect(statSync(agent()).mode & 0o777).toBe(0o600);

    system.calls.length = 0;
    expect(await installed().install()).toMatchObject({ action: 'unchanged' });
    expect(system.changes).toEqual([]);
    build('#!/bin/sh\n# the next version\n');
    expect(await installed().install()).toMatchObject({ action: 'updated' });
    expect(system.changes).toEqual(['bootout', 'bootstrap']);
  },
);

mac('a checkout installs its build exactly like a release', async () => {
  rmSync(program());
  await checkout().install();
  expect(await readLaunchdPlist({ path: agent() })).toMatchObject({
    ProgramArguments: [launcherPath(), servicePath(), 'serve'],
    AssociatedBundleIdentifiers: ['com.stitchgram.service'],
    WorkingDirectory: '/',
    EnvironmentVariables: { STITCHGRAM_PROGRAM: program() },
  });
  // The list of processes shows the name of the file, so the program stands there under the name of the service.
  expect([launcherPath(), servicePath()].map((path) => basename(path))).toEqual([
    'stitchgram-launcher',
    'stitchgram-service',
  ]);
  expect(statSync(servicePath()).ino).toBe(statSync(program()).ino);
  const written = readFileSync(agent(), 'utf8');

  // The program itself finds its own service, and nothing changes.
  system.calls.length = 0;
  expect(await released().install()).toMatchObject({ action: 'unchanged' });
  expect([system.changes, readFileSync(agent(), 'utf8')]).toEqual([[], written]);
});

mac('the service of an earlier checkout becomes the installed program', async () => {
  const marked = (folder: string) =>
    readFileSync(agent(), 'utf8').replace(
      /(STITCHKIT_SERVICE_INSTALLATION<\/key>\s*<string>)[^<]*/,
      `$1${folder}`,
    );
  await released().install();
  const own = readFileSync(agent(), 'utf8');
  writeFileSync(agent(), marked('/work/one'));
  await system.load(agent());
  expect(readFileSync(agent(), 'utf8')).not.toBe(own);
  expect(await refusal(released().install())).toBe('FOREIGN_OWNER');
  const same = installed({ parts: parts(), earlier: ['/work/one'] });
  expect(await same.install()).toMatchObject({ action: 'updated' });
  expect(readFileSync(agent(), 'utf8')).toBe(own);
});

mac('another installation does not take the service over', async () => {
  await released().install();
  system.calls.length = 0;
  const before = readFileSync(agent(), 'utf8');
  for (const stranger of [other(), installed({ program: join(home, 'other') })])
    for (const work of [
      stranger.install,
      stranger.restart,
      stranger.stop,
      stranger.status,
      stranger.uninstall,
    ])
      expect(await refusal(work())).toBe('FOREIGN_OWNER');
  expect(system.changes).toEqual([]);
  expect(readFileSync(agent(), 'utf8')).toBe(before);
});

mac(
  'an update starts the new program, and the program outlives the service',
  async () => {
    expect(await released().install()).toMatchObject({ action: 'installed' });
    expect(await released().install()).toMatchObject({ action: 'unchanged' });
    // An update puts another program at the same path.
    build('#!/bin/sh\n# the next version\n');
    const { command = '', parent } = system.processes.get(CHILD) ?? {};
    // macOS finds no file any more for the program that still runs.
    system.processes.set(CHILD, { command, ...(parent && { parent }) });
    expect(await released().install()).toMatchObject({ action: 'updated' });
    await released().uninstall({ removeApp: true });
    expect([existsSync(libexec()), existsSync(servicePath())]).toEqual([false, false]);
    expect(existsSync(program())).toBe(true);
  },
);

mac('a release takes the service of version 0.7.2 over, or leaves it alone', async () => {
  await installed().install();
  const before = readFileSync(agent(), 'utf8').replace(NAMED, '');
  writeFileSync(agent(), before);
  expect(await released().status()).toMatchObject({ running: true, movePending: true });

  system.sign(program(), { identifier: PROGRAM_ID, team: 'STRANGER12' });
  expect(await refusal(released().install())).toBe('FOREIGN_OWNER');
  system.sign(program(), { identifier: PROGRAM_ID });
  answers = false;
  await expect(released().install()).rejects.toMatchObject({
    code: 'NOT_READY',
    details: { earlierIsBack: true },
  });
  expect([readFileSync(agent(), 'utf8'), existsSync(libexec())]).toEqual([before, false]);
  expect(await released().status()).toMatchObject({ running: true, movePending: true });

  answers = true;
  expect(await released().install()).toMatchObject({
    action: 'updated',
    movePending: false,
  });
  expect(existsSync(join(home, 'stitchgram'))).toBe(true);
});

mac('a service moves out of the Applications folder', async () => {
  await released().install();
  const old = join(home, 'Applications', 'StitchGram Service.app');
  mkdirSync(dirname(old), { recursive: true });
  renameSync(libexec(), old);
  // launchd reads the definition with the old path, as an earlier version wrote it.
  const definition = readFileSync(agent(), 'utf8').replace(libexec(), old);
  writeFileSync(agent(), definition);
  await system.load(agent());
  expect(await released().status()).toMatchObject({ movePending: true });
  expect(await refusal(other().install())).toBe('FOREIGN_OWNER');
  expect(await released().install()).toMatchObject({ action: 'updated' });
  expect(await readLaunchdPlist({ path: agent() })).toMatchObject({
    ProgramArguments: [launcherPath(), servicePath(), 'serve'],
  });
  expect([existsSync(old), existsSync(libexec())]).toEqual([false, true]);
});

mac('a stop keeps the service, and an uninstall removes only the service', async () => {
  // Without a service there is nothing to stop, and that is no failure.
  expect(await installed().stop()).toMatchObject({ installed: false, running: false });
  expect(await installed().uninstall()).toEqual({ serviceRemoved: false });
  await installed().install();
  expect(await installed().stop()).toMatchObject({ installed: true, running: false });
  expect(await installed().status()).toMatchObject({
    startsAtBoot: true,
    running: false,
  });
  expect(await installed().restart()).toMatchObject({ running: true });
  expect(await installed().uninstall()).toEqual({ serviceRemoved: true });
  expect([existsSync(agent()), existsSync(join(home, 'stitchgram'))]).toEqual([
    false,
    true,
  ]);
});

mac(
  'an update of a stopped service starts nothing, and the next start runs it',
  async () => {
    await installed().install();
    await installed().stop();
    build('#!/bin/sh\n# the next version\n');
    answers = false;
    const updated = await installed().install({ keepStopped: true });
    expect(updated).toMatchObject({ running: false });
    expect(await installed().status()).toMatchObject({ installed: true, running: false });
    answers = true;
    expect(await installed().restart()).toMatchObject({ running: true });
  },
);

mac('a service that does not become ready names its log', async () => {
  answers = false;
  await expect(installed().install()).rejects.toThrow(
    join(home, '.local/state/stitchgram/service.log'),
  );
});

mac('a build that does not start gives its place back to the previous one', async () => {
  const checkoutWith = (script: string) =>
    installed({
      parts: {
        ...parts(),
        async program(path) {
          rmSync(path, { force: true });
          build(script);
          return { state: 'installed' };
        },
      },
      ready: async () => {
        if (readFileSync(program(), 'utf8').includes('exit 1'))
          throw new Error('HTTP 503');
        return 'current';
      },
    });
  await checkoutWith('#!/bin/sh\n').install();
  const definition = readFileSync(agent(), 'utf8');
  await expect(checkoutWith('#!/bin/sh\nexit 1\n').install()).rejects.toMatchObject({
    code: 'NOT_READY',
    details: { earlierIsBack: true },
  });
  expect(readFileSync(program(), 'utf8')).toBe('#!/bin/sh\n');
  expect(readFileSync(servicePath(), 'utf8')).toBe('#!/bin/sh\n');
  expect(readFileSync(agent(), 'utf8')).toBe(definition);
  expect(await released().status()).toMatchObject({ running: true });
});

mac('a second owner of the session stops the installation', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  try {
    const busy = installed({ port: () => server.port ?? 0 });
    expect(await refusal(busy.install())).toBe('PORT_IN_USE');
  } finally {
    await server.stop(true);
  }
  expect(existsSync(agent())).toBe(false);
});

mac('another home folder never reaches the real launchd', async () => {
  const real = installed({ system: undefined });
  for (const work of [real.install, real.restart])
    expect(await refusal(work())).toBe('FOREIGN_HOME');
  // There is no service of this home folder, so there is nothing to stop either.
  expect(await real.status()).toMatchObject({ installed: false, running: false });
  expect(await real.stop()).toMatchObject({ installed: false });
});
