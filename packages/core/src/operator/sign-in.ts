import { AppError } from 'stitchkit/contract';
import { Api, type TelegramClient } from 'teleproto';
import type { SessionStore } from '../core/session';
import { createTelegramClient } from '../telegram/client';
import { type ApiKeys, type Conversation, cancelled, type Mistake } from './conversation';

/** Mistakes that a person can correct by typing again. Everything else ends the sign-in. */
const mistakes: Record<string, Mistake> = {
  PHONE_CODE_INVALID: 'code',
  PHONE_CODE_EXPIRED: 'code-expired',
  PHONE_NUMBER_INVALID: 'phone',
  PASSWORD_HASH_INVALID: 'password',
};
const codeOf = (error: unknown) =>
  error instanceof Error &&
  'errorMessage' in error &&
  typeof error.errorMessage === 'string'
    ? error.errorMessage
    : '';

export interface SignInOptions {
  session: SessionStore;
  keys: ApiKeys;
  /** The Telegram users of the other accounts here, with the name of each account. */
  taken: ReadonlyMap<string, string>;
  person: Conversation;
  /** Telegram accepted the keys, so they are worth keeping even when the person stops here. */
  onKeysAccepted: () => Promise<void>;
  /** The person left. Nothing is kept of an unfinished sign-in except accepted keys. */
  signal: AbortSignal;
}
export type SignInResult = { keysRefused: true } | { keysRefused: false; name: string };

/**
 * Connects the session once and signs in only when it is new or signed out. The caller makes
 * sure that no service uses the same session.
 */
export async function signIn(
  options: SignInOptions,
  connect = createTelegramClient,
): Promise<SignInResult> {
  const { session, keys, signal } = options;
  let client: TelegramClient;
  try {
    client = await connect({
      session,
      ...keys,
      signal,
      authorize: (connected) => askTelegram(connected, options),
    });
  } catch (error) {
    if (['API_ID_INVALID', 'API_ID_PUBLISHED_FLOOD'].includes(codeOf(error)))
      return { keysRefused: true };
    throw error;
  }
  try {
    const { id, firstName, lastName, username } = await client.getMe();
    const other = options.taken.get(String(id));
    if (other !== undefined) await refuseSecond(client, session, other);
    return {
      keysRefused: false,
      name: `${[firstName, lastName].filter(Boolean).join(' ')}${username ? ` (@${username})` : ''}`,
    };
  } finally {
    await client.destroy();
  }
}

/** One Telegram user has one account here. The sign-in that has just happened ends, so no unused session stays. */
async function refuseSecond(
  client: TelegramClient,
  session: SessionStore,
  other: string,
): Promise<never> {
  const ended = await client.invoke(new Api.auth.LogOut()).then(
    () => true,
    () => false,
  );
  await session.remove();
  throw new AppError('ACCOUNT_ALREADY_CONNECTED', {
    message: `This Telegram account is already connected here as "${other}".`,
    status: 409,
    hint: ended
      ? 'Sign in with another Telegram account.'
      : 'Telegram did not confirm the end of this sign-in. End it on the phone: Telegram → Settings → Devices.',
  });
}

async function askTelegram(
  client: TelegramClient,
  { keys, person: screen, onKeysAccepted, signal }: SignInOptions,
) {
  // The library can call back once more after the person has left.
  const person: Pick<Conversation, 'ask' | 'show'> = {
    ask(question) {
      signal.throwIfAborted();
      return screen.ask(question);
    },
    show(progress) {
      signal.throwIfAborted();
      screen.show(progress);
    },
  };
  const answers = {
    async password(hint?: string) {
      person.show({ show: 'scanned' });
      return (
        (await person.ask({ ask: 'password', hint: hint || null })) ||
        Promise.reject(cancelled())
      );
    },
    async onError(error: Error) {
      const about = mistakes[codeOf(error)];
      if (!about) throw error;
      person.show({ show: 'mistake', about });
      return false;
    },
  };
  let phone = await person.ask({ ask: 'method' });
  if (!phone) {
    await client.signInUserWithQrCode(keys, {
      ...answers,
      async qrCode({ token }) {
        await onKeysAccepted();
        person.show({
          show: 'qr',
          url: `tg://login?token=${token.toString('base64url')}`,
        });
      },
    });
    person.show({ show: 'scanned' });
    return;
  }
  await client.signInUser(keys, {
    ...answers,
    async phoneNumber() {
      const number = phone || (await person.ask({ ask: 'phone' }));
      phone = '';
      return number || Promise.reject(cancelled());
    },
    async phoneCode(inApp) {
      await onKeysAccepted();
      return (
        (await person.ask({ ask: 'code', inApp: inApp === true })) ||
        Promise.reject(cancelled())
      );
    },
  });
}
