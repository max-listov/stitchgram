import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { foldersOf } from '../core/paths';
import { serviceLogPath } from '../macos/service-log';
import {
  legacyServiceLogPath,
  migrateRuntimeFolders,
  rollbackRuntimeFolders,
} from './migrate-folders';

let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stitchgram-migrate-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('migrates legacy macOS log into state with a verified backup, cleans stale run/, and rolls back cleanly', async () => {
  const oldLog = legacyServiceLogPath(home);
  const newLog = serviceLogPath(home);
  const oldRun = join(foldersOf(home).data, 'run');

  mkdirSync(dirname(oldLog), { recursive: true });
  writeFileSync(oldLog, '2026-12-27 inf stitchgram:server started\n', { mode: 0o600 });
  mkdirSync(oldRun, { recursive: true });
  writeFileSync(join(oldRun, 'icon.webp'), 'fake-webp');

  const first = await migrateRuntimeFolders({ home, keepDays: 30 });
  expect(first.moved).toHaveLength(1);
  expect(first.moved[0]?.from).toBe(oldLog);
  expect(first.moved[0]?.to).toBe(newLog);
  expect(existsSync(oldLog)).toBe(false);
  expect(existsSync(newLog)).toBe(true);
  expect(readFileSync(newLog, 'utf8')).toBe('2026-12-27 inf stitchgram:server started\n');
  expect(existsSync(first.moved[0]?.kept ?? '')).toBe(true);
  expect(first.cleaned).toEqual([oldRun]);
  expect(existsSync(oldRun)).toBe(false);

  // Second call is idempotent.
  const second = await migrateRuntimeFolders({ home, keepDays: 30 });
  expect(second.moved).toEqual([]);
  expect(second.cleaned).toEqual([]);

  // Rollback restores the original file byte-for-byte from the kept backup.
  const restored = rollbackRuntimeFolders(first.moved);
  expect(restored).toEqual([oldLog]);
  expect(readFileSync(oldLog, 'utf8')).toBe('2026-12-27 inf stitchgram:server started\n');
});
