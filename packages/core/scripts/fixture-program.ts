#!/usr/bin/env bun
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { profileStore } from '../src/cli/profile';
import { accountSessions } from '../src/core/session';
import { stitchGramVersion } from '../src/core/version';
/**
 * Plays the program that the app starts, for the development app and its checks. In `setup --screen app` and
 * `login --screen app` the questions and their order come from the real code. Telegram and the service are invented,
 * and so are the results of the commands without questions. Saved profiles go to the folder of the fixture.
 *
 * The code 00000 and the password "wrong" are refused. A scan of the QR code happens by itself.
 * The port 4999 is in use.
 */
import { environment } from '../src/env';
import type { ServiceManager } from '../src/host/managed';
import { appConversation, cancelled } from '../src/operator/conversation';
import { login, setup } from '../src/operator/setup';
import type { SignInOptions, SignInResult } from '../src/operator/sign-in';
import { untilAborted } from '../src/telegram/client';

const {
  STITCHGRAM_PROFILES: profiles,
  FIXTURE_URL: url,
  FIXTURE_TOKEN: token,
} = environment;
const pace = Number(environment.FIXTURE_PACE ?? 1_000);
if (!profiles || !url || !token)
  throw new Error('Run this program through: bun run app:dev --sign-in');
const {
  positionals: [command = ''],
  values: options,
} = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string', default: 'main' },
    screen: { type: 'string' },
    file: { type: 'string' },
    port: { type: 'string' },
    check: { type: 'boolean' },
    confirm: { type: 'boolean' },
    signOut: { type: 'boolean' },
    json: { type: 'boolean' },
  },
});

/** The commands without questions, with the answers of the real ones. */
const commands: Record<string, () => unknown> = {
  logout: () => ({
    accounts: [{ account: options.name, result: 'ended' }],
    service: options.name === 'main' ? 'removed' : 'running',
    signedIn: options.name === 'main' ? ['work'] : ['main'],
  }),
  rotate_key: () => ({ profile: 'local', otherProfiles: ['agent'] }),
  change_port: () =>
    options.port === '4999'
      ? Promise.reject(
          new Error('The port 4999 cannot be used. Another program may hold it.'),
        )
      : { port: Number(options.port), previousPort: 3033, otherProfiles: ['agent'] },
  update: () => ({
    action: options.check ? 'available' : 'updated',
    version: options.check ? stitchGramVersion : '9.0.0',
    latest: '9.0.0',
  }),
  uninstall: () => ({
    removed: ['background service', 'StitchGram app'],
    kept: [],
    signedIn: options.signOut ? [] : ['main'],
  }),
  configure: async () => ({
    profile: options.name,
    path: profileStore(profiles).write(
      options.name,
      JSON.parse(await text(process.stdin)),
    ),
  }),
  service: () => ({
    ...{ installed: true, running: true, startsAtBoot: true, pid: 1 },
    ...{ unfinished: false, movePending: false },
    plistPath: '/invented/com.stitchgram.service.plist',
    logPath: '/invented/stitchgram-service.log',
  }),
  remove_profile() {
    rmSync(profileStore(profiles).pathFor(options.name));
    return { removed: options.name };
  },
};
const quiet = commands[command];
if (quiet) {
  await Bun.sleep(pace);
  try {
    if (
      !['update', 'uninstall', 'configure', 'service'].includes(command) &&
      !options.confirm
    )
      throw new Error('--confirm is missing');
    console.log(JSON.stringify(await quiet()));
    process.exit(0);
  } catch (error) {
    console.error(
      JSON.stringify({
        error: 'FIXTURE',
        retryable: false,
        details: { message: error instanceof Error ? error.message : String(error) },
        _hint: 'This is invented.',
      }),
    );
    process.exit(1);
  }
}

const ended = new AbortController();
const root = mkdtempSync(join(tmpdir(), 'stitchgram-sign-in-'));
// A sign-in without a setup finds the configuration and the service of an earlier one.
let running = command === 'login';
if (running)
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=fixture\nAPI_PORT=1\n');
const wait = (steps: number) => untilAborted(Bun.sleep(steps * pace), ended.signal);

async function signIn({
  keys,
  person,
  onKeysAccepted,
}: SignInOptions): Promise<SignInResult> {
  await wait(1);
  if (/^0+$/.test(keys.apiHash)) return { keysRefused: true };
  if (await person.ask({ ask: 'method' })) {
    await wait(1);
    await onKeysAccepted();
    while ((await person.ask({ ask: 'code', inApp: true })) === '00000') {
      await wait(1);
      person.show({ show: 'mistake', about: 'code' });
    }
  } else {
    await onKeysAccepted();
    for (let turn = 0; turn < 2; turn++) {
      person.show({
        show: 'qr',
        url: `tg://login?token=${Buffer.from(`This is an invented code ${turn}`).toString('base64url')}`,
      });
      await untilAborted(Bun.sleep(8_000), ended.signal);
    }
  }
  person.show({ show: 'scanned' });
  await wait(1);
  while ((await person.ask({ ask: 'password', hint: 'the usual one' })) === 'wrong') {
    await wait(1);
    person.show({ show: 'mistake', about: 'password' });
  }
  await wait(1);
  return {
    keysRefused: false,
    name:
      options.name === 'main'
        ? 'Emma Miller (@emmamiller_demo)'
        : 'Emma at Work (@emmawork_demo)',
  };
}

const manager: ServiceManager = {
  async install() {
    await Bun.sleep(2 * pace);
    running = true;
    profileStore(profiles).write('local', { url, token, timeoutMs: 30_000 });
    return { action: 'installed' };
  },
  restart: async () => ({}),
  stop: async () => ({}),
  uninstall: async () => ({ serviceRemoved: true }),
  status: async () => ({
    installed: running,
    running,
    startsAtBoot: true,
    unfinished: false,
  }),
};

const person = appConversation(
  process.stdin,
  (line) => process.stdout.write(line),
  () => ended.abort(cancelled()),
);
const installation = {
  root,
  sessions: accountSessions(root, 'linux'),
  person,
  manager,
  signIn,
  signal: ended.signal,
  ready: async () => false,
  users: async () => new Map<string, string>(),
};
try {
  await (command === 'login' ? login(installation, options.name) : setup(installation));
} catch (error) {
  person.show({
    show: 'failed',
    code: 'FIXTURE',
    message: error instanceof Error ? error.message : String(error),
    hint: null,
  });
  process.exitCode = 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}
process.exit();
