/** Loaded before the service instead of a real Telegram. HOME is a temporary folder, `start.test.ts` starts it. */

import { homedir } from 'node:os';
import { join } from 'node:path';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import { environment } from '../env';
import { MARKER } from './failure-markers';
import { refuseKeychainWindows, temporaryKeychain } from './keychain';

/** `silent` never connects, `crash` fails meanwhile, `ready` works, and so does `locked`, but the keychain refuses. */
const { FIXTURE_TELEGRAM: answer } = environment;
if (process.platform === 'darwin' && answer === 'ready')
  await temporaryKeychain(join(homedir(), 'Library', 'Keychains', 'fixture.keychain-db'));
else refuseKeychainWindows();

const emma = new Api.User({ id: bigInt(512000100), firstName: 'Emma', self: true });
Object.assign(TelegramClient.prototype, {
  async connect(this: TelegramClient) {
    await this.session.load();
    console.log('fixture: connecting');
    if (answer === 'crash')
      setTimeout(() => {
        throw new Error(`Unexpected ${MARKER}`);
      }, 10);
    if (answer === 'silent' || answer === 'crash') await new Promise<never>(() => {});
    return true;
  },
  isUserAuthorized: async () => true,
  getMe: async () => emma,
  async *iterDialogs() {},
});
