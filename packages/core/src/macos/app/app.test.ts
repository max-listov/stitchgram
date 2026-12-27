import { expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  keyContract,
  keysContract,
  recipientsContract,
  telegramContract,
  testAdminContract,
  testRunnerContract,
  windowScreen,
} from '@stitchgram/shared';
import { macosInstalledLiveSources } from 'stitchkit-macos';
import { repositoryRoot } from '../../core/paths';
import { STITCHGRAM_APP } from '../bundle';
import { agentMarks } from './agent-marks';
import { appSources, swiftFiles } from './build';
import { APP } from './identity';
import { swiftClient } from './swift-client';

const source = (name: string) =>
  Bun.file(join(repositoryRoot, 'macos/StitchGramApp/Sources', name)).text();

test('the app has words for every recorded operation', async () => {
  const known = new Set(
    [...(await source('Entry.swift')).matchAll(/^ {4}"([\w.]+)": Verb/gm)].map(
      (match) => match[1],
    ),
  );
  expect(known.size).toBeGreaterThan(20);
  const recorded = [
    ...Object.keys(telegramContract.endpoints),
    ...Object.keys(testAdminContract.endpoints).map((name) => `testAdmin.${name}`),
    ...Object.keys(recipientsContract.endpoints).map((name) => `recipients.${name}`),
    ...Object.keys(keysContract.endpoints).map((name) => `keys.${name}`),
    ...Object.keys(keyContract.endpoints).map((name) => `key.${name}`),
    ...Object.keys(testRunnerContract.endpoints)
      .filter((name) => name !== 'run')
      .map((name) => `test.${name}`),
  ];
  expect(recorded.filter((name) => !known.has(name))).toEqual([]);
});

test('the app and the service are separate products', async () => {
  expect(APP.bundleId).not.toBe(STITCHGRAM_APP.bundleId);
  expect(APP.name).not.toBe(STITCHGRAM_APP.name);
  expect(await source('LocalService.swift')).toContain(`"${STITCHGRAM_APP.label}"`);
});

test('the generated client covers only what the app calls', () => {
  const files = swiftClient();
  const calls = (name: string) =>
    [...(files[name] ?? '').matchAll(/^ {4}func `?(\w+)`?\(/gm)].map((match) => match[1]);
  expect(calls('API+ActivityService.swift')).toEqual([
    'list',
    'access',
    'peers',
    'photo',
  ]);
  expect(calls('API+GrantsService.swift')).toEqual(['issue', 'update', 'revoke']);
  expect(calls('API+RecipientsService.swift')).toEqual(['add', 'note', 'remove']);
  expect(calls('API+KeysService.swift')).toEqual(['issue', 'update', 'revoke', 'decide']);
  expect(calls('API+WindowService.swift')).toEqual(['asks', 'tell']);
  expect(files['API+LiveService.swift']).toContain('func followWatch(');
  expect(files['API+OwnerService.swift']).toContain('func followAsks(');
  expect(Object.values(files).join('\n')).not.toContain('sendMessage');
});

test('every page of the window has a name for the command that opens it', async () => {
  const [, pages = ''] =
    /enum Section: String[^{]*\{\s*case ([a-z, ]+)/u.exec(
      await source('MainWindow.swift'),
    ) ?? [];
  expect(pages.split(',').map((name) => name.trim())).toEqual([...windowScreen.options]);
});

test('coloured marks keep their colours and the others follow the text', () => {
  const kinds = Object.fromEntries(
    [
      ...agentMarks().matchAll(/"(\w+)": \.init\(takesTextColor: (\w+), png: "iVBOR/gu),
    ].map((match) => [match[1], match[2]]),
  );
  expect(kinds).toEqual({
    claude: 'false',
    codex: 'true',
    opencode: 'true',
    gemini: 'false',
    cursor: 'true',
    antigravity: 'false',
  });
}, 30_000);

test('only a live build of the installed app has the live code', () => {
  const live = (paths: string[]) => paths.filter((path) => path.includes('/Live'));
  const { host, app } = macosInstalledLiveSources();
  const development = [...swiftFiles('Live'), ...host, ...app];
  expect(development.length).toBeGreaterThan(2);
  expect(live(development)).toEqual(development);
  expect(live(appSources())).toEqual([]);
});
