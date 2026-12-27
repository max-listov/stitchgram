import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SystemdHostAdapter } from 'stitchkit/service-host';
import { linuxService } from './systemd';

const home = mkdtempSync(join(tmpdir(), 'stitchgram-systemd-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const NOTHING = [
  ...['LoadState=not-found', 'ActiveState=inactive', 'SubState=dead', 'MainPID=0'],
  ...['UnitFileState=', 'FragmentPath=', 'DropInPaths=', 'NeedDaemonReload=no'],
].join('\n');

/** The unit that an installation writes. This systemd has nothing and starts nothing. */
async function unitOf(program: { path: string; args: string[]; compiled: boolean }) {
  const files = new Map<string, string>();
  const systemd: SystemdHostAdapter = {
    runCommand: async (_, args) =>
      args.includes('daemon-reload')
        ? { exitCode: 1, stdout: '', stderr: 'the test ends here' }
        : { exitCode: 0, stdout: NOTHING, stderr: '' },
    readFile: async () => null,
    async writeFileAtomic(path, content) {
      files.set(path, String(content));
    },
    removeFile: async () => {},
    inspectPath: async (path) =>
      path === '/run/systemd/system' ? { kind: 'other' } : { kind: 'missing' },
    canonicalPath: async (path) => path,
    listDir: async () => null,
    now: () => 0,
    sleep: async () => {},
  };
  const service = linuxService({
    program: { ...program, workingDirectory: '/srv/stitchgram' },
    home,
    port: () => 4100,
    ready: async () => 'current',
    systemd,
  });
  const before = await service.status();
  await service.install().catch(() => {
    // Best effort: the invented systemd starts nothing, and this test reads only the written unit.
  });
  return {
    before,
    unit: files.get(join(home, '.config/systemd/user/stitchgram.service')) ?? '',
  };
}

test("a checkout runs its sources in the user's manager and starts at boot", async () => {
  const { unit, before } = await unitOf({
    path: '/opt/bun/bin/bun',
    args: ['src/server/index.ts'],
    compiled: false,
  });
  expect(before).toMatchObject({ installed: false, running: false, unfinished: false });
  expect(unit).toMatch(/^ExecStart=.*\/opt\/bun\/bin\/bun.* .*src\/server\/index\.ts/m);
  expect(unit).toMatch(/^WorkingDirectory=.*\/srv\/stitchgram/m);
  expect(unit).toMatch(/^Environment=.*PATH=\/opt\/bun\/bin:/m);
  const lines = unit.split('\n');
  for (const line of [
    'Restart=always',
    'WantedBy=default.target',
    'KillMode=mixed',
    'UMask=0077',
    'NoNewPrivileges=yes',
  ])
    expect(lines).toContain(line);
  // User managers have no privileges to switch the account.
  expect(unit).not.toMatch(/^User=/m);
  // The drain and the forced cleanup end before systemd kills the service.
  expect(Number(/^TimeoutStopSec=(\d+)/m.exec(unit)?.[1])).toBeGreaterThanOrEqual(20);
});
