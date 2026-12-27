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
import { join } from 'node:path';
import { SettingsCommandOutputSchema } from 'stitchkit/cli';
import { SettingsError } from 'stitchkit/program';
import { environment } from '../env';
import { foldersOf } from './paths';
import {
  effectiveApiHost,
  effectiveApiPort,
  effectiveLogLevel,
  stitchGramSettings,
} from './settings';

let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stitchgram-settings-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function runCli(args: string[]) {
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, '../cli/index.ts'), ...args],
    {
      env: { ...environment, HOME: home, LOG_LEVEL: '', API_HOST: '', API_PORT: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

test('defaults are returned when no settings file exists', () => {
  const envFilePath = join(home, '.config', 'stitchgram', '.env');
  const env = {};
  expect(effectiveLogLevel({ home, env })).toBe('info');
  expect(effectiveApiHost({ home, envFilePath, env })).toBe('127.0.0.1');
  expect(effectiveApiPort({ home, envFilePath, env })).toBe(3033);
});

test('settings command sets, confirms, audits and resets values using the same readers', async () => {
  const envFilePath = join(home, '.config', 'stitchgram', '.env');
  const env = {};

  const changed = await runCli([
    'settings',
    'log-level',
    'debug',
    '--why',
    'Investigate reconnect',
    '--json',
  ]);
  expect(changed.exitCode).toBe(0);
  expect(effectiveLogLevel({ home, env })).toBe('debug');

  const portChanged = await runCli([
    'settings',
    'api-port',
    '4044',
    '--why',
    'Avoid port conflict',
    '--json',
  ]);
  expect(portChanged.exitCode).toBe(0);
  expect(effectiveApiPort({ home, envFilePath, env })).toBe(4044);

  const folders = foldersOf(home);
  expect(existsSync(join(folders.config, 'settings.json'))).toBe(true);
  expect(existsSync(join(folders.state, 'settings-journal.json'))).toBe(true);
  const journal = readFileSync(join(folders.state, 'settings-journal.json'), 'utf8');
  expect(journal).toContain('Investigate reconnect');
  expect(journal).toContain('Avoid port conflict');

  const reset = await runCli([
    'settings',
    'log-level',
    '--reset',
    '--why',
    'Back to normal',
    '--json',
  ]);
  expect(reset.exitCode).toBe(0);
  expect(effectiveLogLevel({ home, env })).toBe('info');

  const listed = await runCli(['settings', '--json']);
  expect(listed.exitCode).toBe(0);
  const payload = SettingsCommandOutputSchema.parse(JSON.parse(listed.stdout));
  expect(payload.settings.map((item) => item.name)).toEqual([
    'log-level',
    'api-host',
    'api-port',
  ]);
  expect(payload.settings.find((item) => item.name === 'api-port')).toMatchObject({
    set: true,
    value: 4044,
  });
});

test('non-loopback api-host emits a warning, and invalid values or broken files fail cleanly', async () => {
  const envFilePath = join(home, '.config', 'stitchgram', '.env');
  const env = {};
  const settings = stitchGramSettings({ home, envFilePath, env });

  const warned = await settings.change([{ name: 'api-host', value: '0.0.0.0' }], {
    why: 'Expose on private LAN',
  });
  expect(warned.warnings.length).toBeGreaterThan(0);
  expect(effectiveApiHost({ home, envFilePath, env })).toBe('0.0.0.0');

  const invalid = await runCli([
    'settings',
    'log-level',
    'verbose',
    '--why',
    'Invalid',
    '--json',
  ]);
  expect(invalid.exitCode).not.toBe(0);

  await expect(
    settings.change([{ name: 'api-port', value: 80 }], { why: 'Privileged port' }),
  ).rejects.toThrow(SettingsError);

  const folders = foldersOf(home);
  mkdirSync(folders.config, { recursive: true });
  writeFileSync(join(folders.config, 'settings.json'), '{not-json');
  expect(() => settings.read()).toThrow(SettingsError);
});

test('settings.json overrides .env fallback while process environment still wins', async () => {
  const folders = foldersOf(home);
  mkdirSync(folders.config, { recursive: true });
  const envFilePath = join(folders.config, '.env');
  writeFileSync(envFilePath, 'API_HOST=127.0.0.2\nAPI_PORT=3100\n');

  expect(effectiveApiHost({ home, envFilePath, env: {} })).toBe('127.0.0.2');
  expect(effectiveApiPort({ home, envFilePath, env: {} })).toBe(3100);

  const settings = stitchGramSettings({ home, envFilePath, env: {} });
  await settings.change([{ name: 'api-port', value: 3200 }], {
    why: 'Move port by command',
  });
  expect(effectiveApiPort({ home, envFilePath, env: {} })).toBe(3200);
  expect(effectiveApiPort({ home, envFilePath, env: { API_PORT: '3300' } })).toBe(3300);
});
