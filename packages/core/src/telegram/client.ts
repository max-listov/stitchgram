import { MAIN_ACCOUNT } from '@stitchgram/shared';
import { TelegramClient } from 'teleproto';
import { Logger, LogLevel } from 'teleproto/extensions/Logger';
import { StringSession } from 'teleproto/sessions';
import { commandPrefix } from '../core/paths';
import { SessionRejected, type SessionStore } from '../core/session';
import { logTelegramConnection, telegramConnectionOptions } from './connection';
import { libraryLogger } from './library-log';

export async function createTelegramClient({
  account = MAIN_ACCOUNT,
  session,
  apiId,
  apiHash,
  authorize,
  signal,
}: {
  /** The name of the account in the log. */
  account?: string;
  session: SessionStore;
  apiId: number;
  apiHash: string;
  /** Signs in when the session is new or signed out. Without it, such a session is refused. */
  authorize?: (client: TelegramClient) => Promise<unknown>;
  /** Ends a sign-in or a connection attempt, which the library itself repeats without a limit. */
  signal?: AbortSignal;
}): Promise<TelegramClient> {
  const known = await session.read(authorize !== undefined);
  if (!known && !authorize)
    throw new SessionRejected(
      'SESSION_MISSING',
      `There is no Telegram session yet. Sign in: ${commandPrefix} login`,
    );

  const client = new TelegramClient(
    new StringSession(known),
    apiId,
    apiHash,
    // A person reads the screen of a sign-in. The log belongs to the service.
    {
      ...telegramConnectionOptions,
      baseLogger: authorize ? new Logger(LogLevel.NONE) : libraryLogger(account),
    },
  );
  if (!authorize) logTelegramConnection(client, account);

  try {
    await untilAborted(client.connect(), signal);
    if (!(await untilAborted(client.isUserAuthorized(), signal))) {
      if (!authorize)
        throw new SessionRejected(
          'SESSION_SIGNED_OUT',
          `The Telegram session is signed out. Sign in again: ${commandPrefix} login`,
        );
      await untilAborted(authorize(client), signal);
      if (!(await client.isUserAuthorized()))
        throw new Error('Telegram authorization did not complete');
    }

    const current = String(client.session.save());
    if (!current) throw new Error('Telegram gave no session to keep');
    await session.write(current);
    if (authorize) await session.forgetEarlier();
    return client;
  } catch (error) {
    await client.destroy();
    throw error;
  }
}

/** Stops waiting on an abort. The library itself waits for a lost connection without a limit. */
export async function untilAborted<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return work;
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([work, promise]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
