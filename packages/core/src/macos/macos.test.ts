import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compileMacosLauncher,
  LAUNCHER_EXIT_NOT_LAUNCHD,
} from 'stitchkit/service-host/macos';
import { STITCHGRAM_APP } from './bundle';
import {
  defaultExpectedOwner,
  evaluateServiceOwner,
  parseBtmEntries,
  type ServiceOwnerSnapshot,
} from './verify';

// macOS lists login items with the numeric user ID in place of the home folder name.
const loginItemsHome = '/Users/501';
const EXPECTED = {
  ...defaultExpectedOwner('/Users/example'),
  port: 3033,
};

type HealthySnapshot = ServiceOwnerSnapshot &
  Record<'plist' | 'bundle' | 'loginItems', object>;
function healthySnapshot(): HealthySnapshot {
  return {
    plist: {
      Label: EXPECTED.label,
      AssociatedBundleIdentifiers: [EXPECTED.bundleId],
      ProgramArguments: [EXPECTED.launcherPath, EXPECTED.servicePath, 'serve'],
      WorkingDirectory: EXPECTED.workingDirectory,
      KeepAlive: true,
      RunAtLoad: true,
      ExitTimeOut: 25,
      mode: '600',
    },
    bundle: {
      signature: {
        bundlePath: EXPECTED.appPath,
        identifier: EXPECTED.bundleId,
        teamIdentifier: 'TEAM123456',
        cdHash: '0123456789abcdef0123456789abcdef01234567',
        authorities: ['Developer ID Application: Example Developer (TEAM123456)'],
        hasHardenedRuntime: true,
      },
      signatureError: null,
      infoBundleId: EXPECTED.bundleId,
      infoExecutable: STITCHGRAM_APP.executable,
      iconName: 'AppIcon.icns',
      iconFileExists: true,
      iconSha256Base64: 'abc==',
      sealedHash2: 'abc==',
      iconHashMatchesSealed: true,
      nsWorkspaceIconValid: true,
      nsWorkspaceIconSummary: '32.0x32.0:32',
      spotlightBundlePaths: [EXPECTED.appPath],
    },
    process: {
      launchd: {
        loaded: true,
        state: 'running',
        pid: 51001,
        program: EXPECTED.launcherPath,
      },
      listeners: [
        { pid: 51002, command: 'stitchgram-service', address: '127.0.0.1:3033' },
      ],
      serverPids: [51002],
      sqlitePids: [51002],
      strangers: [],
      mainPpid: 1,
      listenerPpid: 51001,
      subtree: {
        status: 'attributed',
        rootPid: 51001,
        expectedBundlePath: EXPECTED.appPath,
        checked: [
          {
            status: 'attributed',
            pid: 51001,
            responsiblePid: 51001,
            responsiblePath: EXPECTED.launcherPath,
            expectedBundlePath: EXPECTED.appPath,
          },
          {
            status: 'attributed',
            pid: 51002,
            responsiblePid: 51001,
            responsiblePath: EXPECTED.launcherPath,
            expectedBundlePath: EXPECTED.appPath,
          },
        ],
        misattributed: [],
        unavailable: [],
        gonePids: [],
      },
    },
    loginItems: [
      {
        name: 'StitchGram Service',
        developerName: 'Example Developer',
        teamIdentifier: 'TEAM123456',
        disposition: '[enabled, allowed, not notified] (0x3)',
        enabled: true,
        identifier: EXPECTED.btmIdentifier,
        url: `${loginItemsHome}/Library/LaunchAgents/com.stitchgram.service.plist`,
        executablePath: `${loginItemsHome}/.local/libexec/StitchGram Service.app/Contents/MacOS/stitchgram-launcher`,
        normalizedExecutablePath: EXPECTED.launcherPath,
        assocBundleIds: [EXPECTED.bundleId],
        parentIdentifier: EXPECTED.btmParentId,
        generation: 1,
      },
    ],
    httpCli: {
      origin: 'http://127.0.0.1:3033',
      profileUrl: 'http://127.0.0.1:3033',
      unauthStatus: 401,
      authStatus: 200,
      ready: true,
      health: 'healthy',
      epoch: 'epoch-1',
      telegramConnected: true,
      telegramState: 'connected',
      cliEventsOk: true,
    },
  };
}

describe('evaluateServiceOwner', () => {
  test('passes for standalone signed service bundle', () => {
    const result = evaluateServiceOwner(healthySnapshot(), EXPECTED);
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
  });

  test('fails on direct bun launch even when HTTP and CLI are healthy', () => {
    const snapshot = healthySnapshot();
    snapshot.plist.ProgramArguments = [
      '/Users/example/.bun/bin/bun',
      'src/server/index.ts',
    ];
    delete snapshot.plist.AssociatedBundleIdentifiers;
    snapshot.process.launchd = {
      loaded: true,
      state: 'running',
      pid: 9999,
      program: '/Users/example/.bun/bin/bun',
    };
    snapshot.process.listeners = [
      { pid: 9999, command: 'bun', address: '127.0.0.1:3033' },
    ];
    snapshot.process.serverPids = [9999];
    snapshot.process.sqlitePids = [9999];
    snapshot.process.mainPpid = 1;
    snapshot.process.listenerPpid = 1;
    snapshot.process.subtree = {
      status: 'misattributed',
      rootPid: 9999,
      expectedBundlePath: EXPECTED.appPath,
      checked: [
        {
          status: 'misattributed',
          pid: 9999,
          responsiblePid: 9999,
          responsiblePath: '/Users/example/.bun/bin/bun',
          expectedBundlePath: EXPECTED.appPath,
          reason: 'bundle-mismatch',
        },
      ],
      misattributed: [
        {
          status: 'misattributed',
          pid: 9999,
          responsiblePid: 9999,
          responsiblePath: '/Users/example/.bun/bin/bun',
          expectedBundlePath: EXPECTED.appPath,
          reason: 'bundle-mismatch',
        },
      ],
      unavailable: [],
      gonePids: [],
    };
    snapshot.loginItems = [
      {
        name: 'bun',
        developerName: 'Jarred Sumner',
        teamIdentifier: '7FRXF46ZSN',
        disposition: '[enabled, allowed, not notified] (0x3)',
        enabled: true,
        identifier: EXPECTED.btmIdentifier,
        url: `${loginItemsHome}/Library/LaunchAgents/com.stitchgram.service.plist`,
        executablePath: `${loginItemsHome}/.bun/bin/bun`,
        normalizedExecutablePath: '/Users/example/.bun/bin/bun',
        assocBundleIds: [],
        parentIdentifier: 'Jarred Sumner',
        generation: 12,
      },
    ];

    const result = evaluateServiceOwner(snapshot, EXPECTED);
    expect(result.ok).toBe(false);
    expect(result.checks.httpCli.passed).toBe(true);
    expect(result.failures).toContain('plist-direct-interpreter');
    expect(result.failures).toContain('plist-missing-associated-bundle');
    expect(result.failures).toContain('main-process-direct-interpreter');
    expect(result.failures).toContain('listener-responsible-is-interpreter');
    expect(result.failures).toContain('btm-interpreter-entry-active');
  });

  test('fails when the service runs under another name', () => {
    const snapshot = healthySnapshot();
    snapshot.process.serverPids = [];
    snapshot.process.strangers = ['/Users/example/.bun/bin/bun'];
    expect(evaluateServiceOwner(snapshot, EXPECTED).failures).toEqual([
      'server-process-missing',
      'listener-is-not-the-service',
      'process-with-another-name',
    ]);
    snapshot.process.strangers = [];
    snapshot.process.serverPids = [51009];
    expect(evaluateServiceOwner(snapshot, EXPECTED).failures).toEqual([
      'listener-is-not-the-service',
    ]);
    const other = healthySnapshot();
    other.plist.ProgramArguments = [EXPECTED.launcherPath, '/opt/other', 'serve'];
    expect(evaluateServiceOwner(other, EXPECTED).failures).toEqual([
      'plist-program-mismatch',
    ]);
  });

  test('a check without the login items says so and does not fail for them', () => {
    const snapshot: ServiceOwnerSnapshot = healthySnapshot();
    snapshot.loginItems = null;
    const result = evaluateServiceOwner(snapshot, EXPECTED);
    expect(result.failures).toEqual([]);
    expect(result.checks.btm).toMatchObject({ checked: false, passed: null });
    snapshot.loginItems = [];
    expect(evaluateServiceOwner(snapshot, EXPECTED).failures).toEqual([
      'btm-signed-entry-missing',
    ]);
  });

  test('fails on duplicate listener, duplicate sqlite owner, or Spotlight bundle duplicate', () => {
    const snapshot = healthySnapshot();
    snapshot.process.listeners.push({
      pid: 51003,
      command: 'bun',
      address: '127.0.0.1:3033',
    });
    snapshot.process.sqlitePids = [51002, 51003];
    snapshot.bundle.spotlightBundlePaths = [
      EXPECTED.appPath,
      '/Users/example/tmp/Candidate.app',
    ];
    const result = evaluateServiceOwner(snapshot, EXPECTED);
    expect(result.ok).toBe(false);
    expect(result.failures).toContain('listener-duplicate');
    expect(result.failures).toContain('sqlite-owner-duplicate');
    expect(result.failures).toContain('bundle-spotlight-duplicate');
  });

  test('parses sfltool dumpbtm entries cleanly', () => {
    const dump = `
 #42:
                 UUID: 11111111-1111-1111-1111-111111111111
                 Name: StitchGram
       Developer Name: Example Developer
      Team Identifier: TEAM123456
          Disposition: [enabled, allowed, not notified] (0x3)
           Identifier: 8.com.stitchgram.service
                  URL: ${loginItemsHome}/Library/LaunchAgents/com.stitchgram.service.plist
      Executable Path: ${loginItemsHome}/.local/libexec/StitchGram Service.app/Contents/MacOS/stitchgram-launcher
    Assoc. Bundle IDs: [ com.stitchgram.service ]
    Parent Identifier: 2.com.stitchgram.service
           Generation: 3
`;
    const entries = parseBtmEntries(dump, '8.com.stitchgram.service', '/Users/example');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.parentIdentifier).toBe('2.com.stitchgram.service');
    expect(entries[0]?.generation).toBe(3);
  });
});

if (process.platform === 'darwin') {
  describe('compiled StitchKit launcher smoke', () => {
    test('refuses direct non-launchd invocation with EX_CONFIG (78)', async () => {
      const work = mkdtempSync(join(tmpdir(), 'stitchgram-sk-launcher-'));
      try {
        const outBin = join(work, 'stitchgram-launcher');
        await compileMacosLauncher({
          outputPath: outBin,
          config: {
            targetExecutable: '/usr/bin/true',
            fixedArgs: [],
            requireLaunchdParent: true,
          },
        });
        const res = Bun.spawnSync([outBin], { stderr: 'pipe' });
        expect(res.exitCode).toBe(LAUNCHER_EXIT_NOT_LAUNCHD);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    });
  });
}
