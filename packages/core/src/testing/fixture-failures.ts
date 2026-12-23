/**
 * A process like the service whose calls fail in every way that a caller or Telegram can cause. Each failure carries
 * private text. `failure-log.test.ts` reads everything that this process prints. Its HOME is a temporary folder.
 */
import '../server/private-output';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Api, TelegramClient } from 'teleproto';
import { AuthKey } from 'teleproto/crypto/AuthKey';
import { FloodWaitError, RPCError } from 'teleproto/errors';
import { StringSession } from 'teleproto/sessions';
import { backgroundAccount } from '../accounts/background';
import { accountSessions } from '../core/session';
import { createTelegramClient } from '../telegram/client';
import { logTelegramConnection } from '../telegram/connection';
import { libraryLogger } from '../telegram/library-log';
import { MARKER, PHONE } from './failure-markers';
import { twoAccounts } from './fixture-accounts';
import { fixture } from './fixture-client';

const home = homedir();
/** The keychain of this Mac stays out of the test. */
const session = accountSessions(home, 'linux')('main');

await using accounts = await twoAccounts({
  answer(request) {
    if (request instanceof Api.messages.SendMessage) {
      if (request.message.includes('wait'))
        throw new FloodWaitError({ request, capture: 12 });
      if (request.message.includes('ended'))
        throw new RPCError('AUTH_KEY_UNREGISTERED', request, 401);
      if (request.message.includes('refused'))
        throw new RPCError(`Refused: ${MARKER}`, request, 403);
      throw new Error(`Lost while sending ${MARKER}`, {
        cause: Object.assign(new Error(MARKER), { code: 'ECONNRESET' }),
      });
    }
    if (request instanceof Api.contacts.ResolveUsername)
      throw new Error(`Cannot find ${MARKER}`);
    return undefined;
  },
});
const { client } = accounts.clients.main;
Object.assign(client, {
  getEntity: async (input: unknown) => {
    if (String(input).includes('harbour_news') || input instanceof Api.Channel)
      return fixture.channel;
    throw new Error(`Cannot find any entity corresponding to "${input}"`);
  },
});

const answers: { code: string; text: string }[] = [];
async function call(path: string, body: object) {
  const { text } = await accounts.send(path, body);
  answers.push({ code: JSON.parse(text).error?.code, text });
}
await call('/getChat', { channel: `https://t.me/+${MARKER}` });
await call('/getMessages', { channel: PHONE, messageIds: [1] });
await call('/sendFile', { channel: '@harbour_news', file: join(home, `${MARKER}.jpg`) });
for (const reason of ['wait', 'ended', 'refused', 'lost'])
  await call('/sendMessage', {
    channel: '@harbour_news',
    message: `${reason} ${MARKER}`,
  });
await call('/activity/peers', { search: '@unknown_example', lookUp: true });
writeFileSync(join(home, 'answers.json'), JSON.stringify(answers));

// The library's own reports, and a session that Telegram does not answer for.
const library = libraryLogger('main');
library.info(`Running with ${MARKER}`);
library.warn(
  `Connection to dc 2 via 192.0.2.1 failed (attempt 3): ${MARKER} ECONNREFUSED`,
);
library.error(`Something new about ${MARKER}`, new Error(MARKER));
library.info('Sleeping for 7s on flood wait (Caused by messages.GetHistory)');
library.error(
  `updates.getDifference failed: 401: SESSION_REVOKED (caused by updates.GetDifference) ${MARKER}`,
);
const link = new TelegramClient(new StringSession(''), 1, MARKER, {
  baseLogger: library,
});
logTelegramConnection(link, 'main');
for (const event of [
  'connect',
  'disconnect',
  'disconnect',
  'reconnecting',
  'connect',
] as const) {
  link._handleConnectionLifecycle(event);
  await Bun.sleep(5);
}
await link.destroy();
TelegramClient.prototype.connect = async () => {
  throw new Error(`No answer about ${MARKER}`);
};
const key = new AuthKey();
await key.setKey(Buffer.alloc(256, 1));
const saved = new StringSession('');
saved.setDC(2, '192.0.2.1', 443);
saved.setAuthKey(key);
writeFileSync(join(home, 'session.txt'), saved.save(), { mode: 0o600 });
const failed = await createTelegramClient({
  account: 'main',
  session,
  apiId: 1,
  apiHash: MARKER,
}).then(
  () => false,
  () => true,
);
if (!failed) throw new Error('The fixture client connected');
const work = backgroundAccount({
  name: 'work',
  create: () =>
    createTelegramClient({ account: 'work', session, apiId: 1, apiHash: MARKER }).then(
      () => {
        throw new Error(MARKER);
      },
    ),
});
work.start();
// The parent process ends a fixture that waits too long.
while (work.state() !== 'failed') await Bun.sleep(5);
await work.stop();

mkdirSync(join(home, 'made'));
writeFileSync(join(home, 'made', 'file'), '');
