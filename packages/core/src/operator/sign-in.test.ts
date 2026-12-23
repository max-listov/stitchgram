import { expect, spyOn, test } from 'bun:test';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { fileSession } from '../core/session';
import { type Conversation, cancelled } from './conversation';
import { type SignInOptions, signIn } from './sign-in';

type QrLogin = Parameters<TelegramClient['signInUserWithQrCode']>[1];
type PhoneLogin = Parameters<TelegramClient['signInUser']>[1];
const session = fileSession('/fixture/session.txt');
const keys = { apiId: 1, apiHash: 'fixture' };
const emma = new Api.User({
  id: bigInt(512000100),
  firstName: 'Emma',
  lastName: 'Miller',
  username: 'emmamiller_demo',
});
const refusal = (errorMessage: string) =>
  Object.assign(new Error(errorMessage), { errorMessage });

/** The answers of Telegram: the code is 12345 and the password is "right". */
class FixtureClient extends TelegramClient {
  destroyed = false;
  constructor() {
    super(new StringSession(''), 1, 'fixture', {});
  }
  override async destroy() {
    this.destroyed = true;
  }
  private async checkPassword(login: Pick<QrLogin, 'password' | 'onError'>) {
    while ((await login.password?.('the usual one')) !== 'right')
      await login.onError(refusal('PASSWORD_HASH_INVALID'));
    return emma;
  }
  override async signInUserWithQrCode(_keys: object, login: QrLogin) {
    await login.qrCode?.({ token: Buffer.from('first'), expires: 0 });
    return this.checkPassword(login);
  }
  override async signInUser(_keys: object, login: PhoneLogin) {
    if (typeof login.phoneNumber === 'function') await login.phoneNumber();
    while ((await login.phoneCode(true)) !== '12345')
      await login.onError(refusal('PHONE_CODE_INVALID'));
    return this.checkPassword(login);
  }
}

function run(
  answers: Record<string, string[]>,
  client = new FixtureClient(),
  signal = new AbortController().signal,
  over: Partial<SignInOptions> = {},
) {
  spyOn(client, 'getMe').mockResolvedValue(emma);
  const seen: string[] = [];
  const person: Conversation = {
    keys: async () => keys,
    async ask(question) {
      seen.push(`ask ${question.ask}`);
      return answers[question.ask]?.shift() ?? '';
    },
    show(progress) {
      seen.push(
        progress.show === 'mistake' ? `mistake ${progress.about}` : progress.show,
      );
    },
  };
  const result = signIn(
    {
      session,
      keys,
      taken: new Map(),
      person,
      signal,
      onKeysAccepted: async () => {
        seen.push('keys kept');
      },
      ...over,
    },
    async ({ authorize }) => {
      await authorize?.(client);
      return client;
    },
  );
  return { seen, result };
}

test('a scanned code asks for the password until it is right', async () => {
  const client = new FixtureClient();
  const { seen, result } = run({ password: ['wrong', 'right'] }, client);
  expect(await result).toEqual({
    keysRefused: false,
    name: 'Emma Miller (@emmamiller_demo)',
  });
  expect(seen).toEqual([
    'ask method',
    'keys kept',
    'qr',
    'scanned',
    'ask password',
    'mistake password',
    'scanned',
    'ask password',
    'scanned',
  ]);
  expect(client.destroyed).toBe(true);
});

test('a phone number asks for the code until it is right', async () => {
  const { seen, result } = run({
    method: ['+15550100'],
    code: ['11111', '12345'],
    password: ['right'],
  });
  expect(await result).toMatchObject({ keysRefused: false });
  expect(seen).toEqual([
    'ask method',
    'keys kept',
    'ask code',
    'mistake code',
    'keys kept',
    'ask code',
    'scanned',
    'ask password',
  ]);
});

test('the Telegram user of another account is refused, and the new sign-in ends at Telegram and here', async () => {
  for (const answers of [true, false]) {
    const client = new FixtureClient();
    const invoke = spyOn(client, 'invoke');
    if (answers) invoke.mockResolvedValue(new Api.auth.LoggedOut({}));
    else invoke.mockRejectedValue(new Error('socket closed'));
    let removed = 0;
    const own = {
      ...session,
      remove: async () => {
        removed++;
      },
    };
    const { result } = run({ password: ['right'] }, client, undefined, {
      session: own,
      taken: new Map([['512000100', 'main']]),
    });
    await expect(result).rejects.toMatchObject({
      code: 'ACCOUNT_ALREADY_CONNECTED',
      message: expect.stringContaining('"main"'),
      hint: expect.stringContaining(answers ? 'another' : 'Devices'),
    });
    expect(invoke.mock.calls.map(([request]) => request)).toEqual([
      expect.any(Api.auth.LogOut),
    ]);
    expect([removed, client.destroyed]).toEqual([1, true]);
  }
  const other = run({ password: ['right'] }, new FixtureClient(), undefined, {
    taken: new Map([['512000999', 'main']]),
  });
  expect(await other.result).toMatchObject({ keysRefused: false });
});

test('refused keys are a normal answer, and another refusal ends the sign-in', async () => {
  const options = {
    session,
    keys,
    taken: new Map(),
    person: { keys: async () => keys, ask: async () => '', show() {} },
    signal: new AbortController().signal,
    onKeysAccepted: async () => {},
  };
  expect(
    await signIn(options, async () => {
      throw refusal('API_ID_INVALID');
    }),
  ).toEqual({ keysRefused: true });
  await expect(
    signIn(options, async () => {
      throw refusal('FLOOD_WAIT');
    }),
  ).rejects.toThrow('FLOOD_WAIT');
});

test('a late call of the library shows and asks nothing after the person has left', async () => {
  const left = new AbortController();
  class SlowClient extends FixtureClient {
    override async signInUserWithQrCode(accepted: object, login: QrLogin) {
      await login.qrCode?.({ token: Buffer.from('first'), expires: 0 });
      left.abort(cancelled());
      return super.signInUserWithQrCode(accepted, login);
    }
  }
  const { seen, result } = run({ password: ['right'] }, new SlowClient(), left.signal);
  await expect(result).rejects.toThrow('Cancelled.');
  expect(seen).toEqual(['ask method', 'keys kept', 'qr', 'keys kept']);
});
