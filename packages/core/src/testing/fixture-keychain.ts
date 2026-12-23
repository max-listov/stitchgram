/**
 * Works with a real keychain of its own: HOME is a temporary folder. `session.test.ts` reads the result.
 * macOS must not open a window here, so every question of the keychain is a refusal.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { $ } from 'bun';
import { accountSessions } from '../core/session';
import { temporaryKeychain } from './keychain';

const home = homedir();
const keychain = join(home, 'Library', 'Keychains', 'fixture.keychain-db');
await temporaryKeychain(keychain);

const file = join(home, 'session.txt');
const [main, work] = ['main', 'work'].map(accountSessions(home, 'darwin'));
if (!main || !work) throw new Error('no sessions');
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'done',
    (error: unknown) =>
      error instanceof Error && 'code' in error ? error.code : String(error),
  );
const seen: Record<string, unknown> = { empty: [await main.exists(), await main.read()] };

writeFileSync(file, 'from the earlier file', { mode: 0o600 });
seen.earlier = [await main.exists(), await main.read(), existsSync(file)];
await main.write('from the earlier file');
await main.forgetEarlier();
seen.moved = [await main.exists(), await main.read(), existsSync(file)];
seen.other = [await work.exists(), await work.read()];
seen.check = [await codeOf(work.check()), await work.exists()];

const reader = Bun.spawn(
  [
    '/usr/bin/security',
    'find-generic-password',
    '-s',
    'StitchGram',
    '-a',
    `main in ${home}`,
  ],
  { stdout: 'pipe', stderr: 'ignore' },
);
seen.withoutSecret = !(await new Response(reader.stdout).text()).includes(
  'from the earlier file',
);

await $`security lock-keychain ${keychain}`.quiet();
seen.locked = [
  await main.exists(),
  ...(await Promise.all([main.read(), main.check(), main.write('another')].map(codeOf))),
];
await $`security unlock-keychain -p fixture ${keychain}`.quiet();
seen.unlocked = await main.read();
await main.remove();
seen.removed = [await main.exists(), await main.read()];
console.log(JSON.stringify(seen));
