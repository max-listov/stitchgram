import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLaunchdPlist } from 'stitchkit/service-host';
import { programPath } from '../host/service';
import { fakeLaunchd } from '../testing/fake-launchd';
import { LEGACY_DEVKIT_LABEL, type MacInstallation, macServiceManager } from './launchd';

const mac = test.if(process.platform === 'darwin');
const FREE_PORT = 39_482;
let home = '';
let launchd: ReturnType<typeof fakeLaunchd>;
let build = 'first';
let answers = true;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'stitchgram-launchd-')));
  launchd = fakeLaunchd();
  [build, answers] = ['first', true];
  writeFileSync(join(home, 'stitchgram'), '#!/bin/sh\n', { mode: 0o755 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const agent = (label = 'com.stitchgram.service') =>
  join(home, 'Library', 'LaunchAgents', `${label}.plist`);
const launcherPath = () =>
  join(home, 'Applications/StitchGram Service.app/Contents/MacOS/stitchgram-launcher');

/** The installed program of a Mac in a temporary folder. */
const installed = (changes: Partial<MacInstallation> = {}) =>
  macServiceManager({
    program: () => ({
      command: [join(home, 'stitchgram'), 'serve'],
      workingDirectory: home,
      environment: { STITCHGRAM_BUILD: build },
    }),
    checkout: null,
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
    launcher: async () => ({ ...current, launcherPath: launcherPath() }),
  });
const current: Omit<Awaited<ReturnType<MacInstallation['launcher']>>, 'launcherPath'> = {
  state: 'current',
  bundlePath: '',
  specDigest: '',
  signature: {
    bundlePath: '',
    identifier: '',
    teamIdentifier: '',
    cdHash: '',
    authorities: [],
    hasHardenedRuntime: true,
  },
};
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'accepted',
    (error) => error.code ?? error.message,
  );

mac(
  'the installed program is its own service, and an update starts the new one',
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
    for (const other of [checkout('/work/two'), installed()])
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

mac('the service of version 0.6.0 in this checkout is updated', async () => {
  await checkout('/work/one').install();
  const named = /\s*<key>STITCHKIT_SERVICE_INSTALLATION<\/key>\s*<string>[^<]*<\/string>/;
  const earlier = readFileSync(agent(), 'utf8');
  expect(earlier).toMatch(named);
  writeFileSync(agent(), earlier.replace(named, ''));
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
