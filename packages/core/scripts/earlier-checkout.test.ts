import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createTestMac } from 'stitchkit/testing/macos';
import { accountSessions, type SessionStore } from '../src/core/session';
import { plistOf } from '../src/macos/launchd';
import { earlierCheckout } from './earlier-checkout';

const mac = test.if(process.platform === 'darwin');
let home = '';
let from = '';
let to = '';
/** The items of the keychain, by account. */
let items: Map<string, string>;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stitchgram-earlier-'));
  from = join(home, 'work', 'stitchgram');
  to = join(home, '.config', 'stitchgram');
  mkdirSync(from, { recursive: true });
  items = new Map([
    ['main', 'session-of-main'],
    ['work', 'session-of-work'],
  ]);
  write(from, '.env', 'TG_API_ID=1\n');
  write(from, 'accounts.json', JSON.stringify({ accounts: [{ name: 'work' }] }));
  write(from, 'watch.work.json', '{}');
  write(from, 'package.json', '{}');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function write(folder: string, name: string, text: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), text);
}
const session = (account: string): SessionStore => ({
  exists: async () => items.has(account),
  read: async () => items.get(account) ?? '',
  write: async () => {},
  forgetEarlier: async () => {},
  remove: async () => {
    items.delete(account);
  },
  check: async () => {},
});
const find = () =>
  earlierCheckout({
    ...{ from, to, home, sessions: session, launchd: createTestMac().launchd },
    moved: accountSessions(to, 'linux'),
  });
const plist = () => plistOf('com.stitchgram.service', home);
function service(owner: string) {
  mkdirSync(dirname(plist()), { recursive: true });
  writeFileSync(
    plist(),
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>com.stitchgram.service</string><key>EnvironmentVariables</key><dict><key>HOME</key><string>${home}</string><key>STITCHKIT_SERVICE_INSTALLATION</key><string>${owner}</string></dict></dict></plist>`,
  );
}

mac(
  'the settings and the sign-ins move, and the checkout keeps them until the end',
  async () => {
    service(from);
    const earlier = await find();
    await earlier?.move();
    for (const name of ['.env', 'accounts.json', 'watch.work.json', 'session.txt'])
      expect(statSync(join(to, name)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(to, 'session.work.txt'), 'utf8')).toBe('session-of-work');
    expect(existsSync(join(to, 'package.json'))).toBe(false);
    expect([items.size, existsSync(join(from, '.env'))]).toEqual([2, true]);

    // An installation that failed after the move continues from here.
    writeFileSync(join(to, 'session.txt'), 'a newer sign-in');
    const again = await find();
    await again?.move();
    expect(readFileSync(join(to, 'session.txt'), 'utf8')).toBe('session-of-main');
    await again?.forget();
    expect([items.size, existsSync(join(from, '.env'))]).toEqual([0, false]);
    expect(existsSync(join(from, 'package.json'))).toBe(true);
    expect(await find()).toBeNull();
  },
);

mac('two different configurations stop the move before anything changes', async () => {
  service(from);
  write(to, '.env', 'TG_API_ID=2\n');
  await expect(find()).rejects.toMatchObject({ code: 'TWO_CONFIGURATIONS' });
  expect(existsSync(join(to, 'accounts.json'))).toBe(false);
  expect(readFileSync(plist(), 'utf8')).toContain('STITCHKIT_SERVICE_INSTALLATION');
});

mac('the service of another installation leaves this checkout alone', async () => {
  service('/work/other');
  expect(await find()).toBeNull();
  expect(existsSync(to)).toBe(false);
});

mac(
  'a checkout without a service brings its configuration, unless there is one',
  async () => {
    await (await find())?.move();
    expect(existsSync(join(to, '.env'))).toBe(true);
    rmSync(to, { recursive: true });
    write(to, '.env', 'TG_API_ID=2\n');
    expect(await find()).toBeNull();
  },
);
