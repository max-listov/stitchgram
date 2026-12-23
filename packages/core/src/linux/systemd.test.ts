import { expect, test } from 'bun:test';
import { linuxService, renderLinuxUnit } from './systemd';

const service = linuxService({
  port: 4100,
  command: ['/opt/bun/bin/bun', 'src/server/index.ts'],
  workingDirectory: '/srv/stitchgram/packages/core',
  environment: { API_PORT: '4100' },
});

test("the unit runs the service in the user's manager and starts it at boot", () => {
  const unit = renderLinuxUnit(service, '/home/tester');
  const lines = unit.split('\n');
  expect(unit).toMatch(/^ExecStart=.*\/opt\/bun\/bin\/bun.* .*src\/server\/index\.ts/m);
  expect(unit).toMatch(/^WorkingDirectory=.*\/srv\/stitchgram\/packages\/core/m);
  expect(unit).toContain('API_PORT=4100');
  expect(lines).toContain('Restart=always');
  expect(lines).toContain('WantedBy=default.target');
  // User managers have no privileges to switch the account.
  expect(unit).not.toMatch(/^User=/m);
  expect(unit).not.toContain('/opt/homebrew');
});

test('the stop timeout covers the drain and the forced cleanup', () => {
  const seconds = Number(
    /^TimeoutStopSec=(\d+)/m.exec(renderLinuxUnit(service, '/home/tester'))?.[1],
  );
  expect(seconds).toBeGreaterThanOrEqual(20);
});
