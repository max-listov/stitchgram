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
import { dirname, join } from 'node:path';
import { readLaunchdPlist } from 'stitchkit/service-host';
import { programPath } from '../host/service';
import { fakeLaunchd } from '../testing/fake-launchd';
import { defaultBundlePaths } from './bundle';
import { LEGACY_DEVKIT_LABEL, type MacInstallation, macServiceManager } from './launchd';

const mac = test.if(process.platform === 'darwin');
const FREE_PORT = 39_482;
let home = '';
let launchd: ReturnType<typeof fakeLaunchd>;
let build = 'first';
let answers = true;
let signedBy: string | null = null;
const TEAM = 'TEAM123456';
/** The processes whose program was replaced after their start. */
const replaced = new Set<string>();
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'stitchgram-launchd-')));
  launchd = fakeLaunchd((target) => {
    if (/^\d+$/.test(target)) return replaced.has(target) ? null : TEAM;
    return target.startsWith(home) ? signedBy : null;
  });
  [build, answers, signedBy] = ['first', true, TEAM];
  replaced.clear();
  writeFileSync(join(home, 'stitchgram'), '#!/bin/sh\n', { mode: 0o755 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const agent = (label = 'com.stitchgram.service') =>
  join(home, 'Library', 'LaunchAgents', `${label}.plist`);
const launcherPath = () => defaultBundlePaths(home).launcherPath;
const libexec = () => join(home, '.local', 'libexec', 'StitchGram Service.app');

/** Puts a program where the app of the service has it. */
const placed = (executable: string): MacInstallation['app'] => ({
  team: async () => TEAM,
  async place(bundlePath) {
    const path = join(bundlePath, 'Contents', 'MacOS', executable);
    if (existsSync(path)) return { state: 'current' };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(
      join(bundlePath, 'Contents', 'Info.plist'),
      `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.stitchgram.service</string><key>CFBundleExecutable</key><string>${executable}</string></dict></plist>`,
    );
    return { state: 'installed' };
  },
});

/** The installed program of a Mac in a temporary folder. It was built without the app of the service. */
const installed = (changes: Partial<MacInstallation> = {}) =>
  macServiceManager({
    program: () => ({
      command: [join(home, 'stitchgram'), 'serve'],
      workingDirectory: home,
      environment: { STITCHGRAM_BUILD: build },
    }),
    checkout: null,
    app: null,
    home,
    port: () => FREE_PORT,
    ready: async () => {
      if (!answers) throw new Error('HTTP 503');
    },
    launchd: launchd.adapter,
    ...changes,
  });
const checkout = (folder: string) =>
  installed({
    checkout: folder,
    program: () => ({
      command: ['/opt/bun/bin/bun', 'src/server/index.ts'],
      workingDirectory: home,
      environment: {},
    }),
    app: placed('stitchgram-launcher'),
  });
/** The program of a release, which carries the app of the service. */
const released = () => installed({ app: placed('StitchGramService') });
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
      WorkingDirectory: home,
      KeepAlive: true,
      RunAtLoad: true,
      ExitTimeOut: 25,
      StandardOutPath: join(home, 'Library/Logs/stitchgram-service.log'),
      EnvironmentVariables: { HOME: home, STITCHGRAM_BUILD: 'first' },
    });
    expect(plist).not.toHaveProperty('AssociatedBundleIdentifiers');
    expect(statSync(agent()).mode & 0o777).toBe(0o600);

    launchd.calls.length = 0;
    expect(await installed().install()).toMatchObject({ action: 'unchanged' });
    expect(launchd.calls).toEqual([]);
    build = 'second';
    expect(await installed().install()).toMatchObject({ action: 'updated' });
    expect(launchd.calls).toEqual(['bootout', 'bootstrap']);
  },
);

mac(
  'a checkout runs through its launcher, and another checkout does not take it over',
  async () => {
    await checkout('/work/one').install();
    expect(await readLaunchdPlist({ path: agent() })).toMatchObject({
      ProgramArguments: [launcherPath()],
      AssociatedBundleIdentifiers: ['com.stitchgram.service'],
      EnvironmentVariables: { STITCHGRAM_PROGRAM: programPath() },
    });
    // The app starts this file itself, so it needs the permission to run.
    expect(statSync(programPath()).mode & 0o111).toBe(0o111);

    launchd.calls.length = 0;
    const before = readFileSync(agent(), 'utf8');
    for (const other of [checkout('/work/two'), installed(), released()])
      for (const work of [
        other.install,
        other.restart,
        other.stop,
        other.status,
        other.uninstall,
      ])
        expect(await refusal(work())).toBe('SERVICE_FROM_ANOTHER_INSTALLATION');
    expect(launchd.calls).toEqual([]);
    expect(readFileSync(agent(), 'utf8')).toBe(before);
  },
);

mac('a release runs its program through an app outside the list of apps', async () => {
  expect(await released().install()).toMatchObject({ action: 'installed' });
  expect(await readLaunchdPlist({ path: agent() })).toMatchObject({
    ProgramArguments: [
      join(libexec(), 'Contents', 'MacOS', 'StitchGramService'),
      join(home, 'stitchgram'),
      'serve',
    ],
    AssociatedBundleIdentifiers: ['com.stitchgram.service'],
  });
  expect(await released().install()).toMatchObject({ action: 'unchanged' });
  // An update puts another program at the same path.
  replaced.add(launchd.pid());
  expect(await released().install()).toMatchObject({ action: 'updated' });
  expect(await refusal(checkout('/work/one').install())).toBe(
    'SERVICE_FROM_ANOTHER_INSTALLATION',
  );
  await released().uninstall({ removeApp: true });
  expect([existsSync(libexec()), existsSync(join(home, 'stitchgram'))]).toEqual([
    false,
    true,
  ]);
});

mac('a release takes the service of version 0.7.2 over, or leaves it alone', async () => {
  await installed().install();
  const before = readFileSync(agent(), 'utf8').replace(NAMED, '');
  writeFileSync(agent(), before);
  expect(await released().status()).toMatchObject({ running: true, movePending: true });

  signedBy = 'STRANGER12';
  expect(await refusal(released().install())).toBe('SERVICE_FROM_ANOTHER_INSTALLATION');
  signedBy = TEAM;
  answers = false;
  expect(await refusal(released().install())).toContain('stitchgram-service.log');
  expect([readFileSync(agent(), 'utf8'), existsSync(libexec())]).toEqual([before, false]);
  expect(await released().status()).toMatchObject({ running: true, movePending: true });

  answers = true;
  expect(await released().install()).toMatchObject({
    action: 'updated',
    movePending: false,
  });
  expect(existsSync(join(home, 'stitchgram'))).toBe(true);
});

mac('a checkout takes its service out of the Applications folder', async () => {
  await checkout('/work/one').install();
  const old = join(home, 'Applications', 'StitchGram Service.app');
  mkdirSync(dirname(old), { recursive: true });
  renameSync(libexec(), old);
  // launchd reads the definition with the old path, as version 0.7.2 wrote it.
  const definition = readFileSync(agent(), 'utf8').replace(libexec(), old);
  await launchd.start(agent(), definition);
  expect(await checkout('/work/one').status()).toMatchObject({ movePending: true });
  expect(await checkout('/work/one').restart()).toMatchObject({ movePending: true });
  expect(await refusal(checkout('/work/two').install())).toBe(
    'SERVICE_FROM_ANOTHER_INSTALLATION',
  );
  expect(await checkout('/work/one').install()).toMatchObject({ action: 'updated' });
  expect(await readLaunchdPlist({ path: agent() })).toMatchObject({
    ProgramArguments: [launcherPath()],
  });
  expect([existsSync(old), existsSync(libexec())]).toEqual([false, true]);
});

mac('the service of version 0.6.0 in this checkout is updated', async () => {
  await checkout('/work/one').install();
  const earlier = readFileSync(agent(), 'utf8');
  expect(earlier).toMatch(NAMED);
  writeFileSync(agent(), earlier.replace(NAMED, ''));
  expect(await checkout('/work/one').install()).toMatchObject({ action: 'updated' });
  expect(readFileSync(agent(), 'utf8')).toBe(earlier);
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

mac('a service that does not become ready names its log', async () => {
  answers = false;
  expect(await refusal(installed().install())).toContain(
    join(home, 'Library/Logs/stitchgram-service.log'),
  );
});

mac('a second owner of the session stops the installation', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  try {
    const busy = installed({ port: () => server.port ?? 0 });
    expect(await refusal(busy.install())).toContain(`in use by PID ${process.pid}`);
  } finally {
    await server.stop(true);
  }
  await installed().install();
  await installed().uninstall();
  writeFileSync(agent(LEGACY_DEVKIT_LABEL), '');
  expect(await refusal(installed().install())).toContain(LEGACY_DEVKIT_LABEL);
  expect(existsSync(agent())).toBe(false);
});

mac('another home folder never reaches the real launchd', async () => {
  const real = installed({ launchd: undefined });
  for (const work of [real.install, real.restart, real.stop, real.status])
    expect(await refusal(work())).toBe('FOREIGN_HOME');
});
