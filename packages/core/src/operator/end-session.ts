import { AppError } from 'stitchkit/contract';
import { Api, TelegramClient } from 'teleproto';
import { Logger, LogLevel } from 'teleproto/extensions/Logger';
import { StringSession } from 'teleproto/sessions';
import type { SessionStore } from '../core/session';
import { untilAborted } from '../telegram/client';
import { endsSession } from '../telegram/failure';
import type { ApiKeys } from './conversation';

export interface EndSessionOptions {
  session: SessionStore;
  keys: ApiKeys;
  signal: AbortSignal;
}
const PATIENCE_MS = 30_000;
/** `already-ended`: the owner ended the session on the phone before. */
export type EndSessionResult = 'ended' | 'already-ended';

const connection = (session: string, { apiId, apiHash }: ApiKeys): TelegramClient =>
  new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 3,
    baseLogger: new Logger(LogLevel.NONE),
  });

/**
 * Ends the session at Telegram and then deletes it here. Without a clear answer from Telegram it stays:
 * without it nobody could end that session from here. The caller makes sure that no service uses it.
 */
export async function endSession(
  { session, keys, signal }: EndSessionOptions,
  connect = connection,
): Promise<EndSessionResult> {
  const client = connect(await session.read(true), keys);
  const limit = AbortSignal.any([signal, AbortSignal.timeout(PATIENCE_MS)]);
  let result: EndSessionResult = 'ended';
  try {
    await untilAborted(client.connect(), limit);
    // The library's own logOut hides every failure.
    await untilAborted(client.invoke(new Api.auth.LogOut()), limit);
  } catch (error) {
    if (!endsSession(error))
      throw new AppError('SIGN_OUT_UNCONFIRMED', {
        message:
          'Telegram did not confirm the sign-out, so the session can still work. It stays saved here.',
        status: 409,
        cause: error,
        hint: 'Try again. You can also end it on the phone: Telegram → Settings → Devices.',
      });
    result = 'already-ended';
  } finally {
    await client.destroy();
  }
  await session.remove();
  return result;
}
