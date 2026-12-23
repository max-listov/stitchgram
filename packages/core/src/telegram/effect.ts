import type { Api, TelegramClient } from 'teleproto';
import { requireTelegramConnection, TelegramUnavailableError } from './connection';

/** One effect, no application replay; preserve certainty at the SDK admission boundary. */
export async function invokeTelegramEffect<R extends Api.AnyRequest>(
  client: TelegramClient,
  request: R,
  signal?: AbortSignal,
): Promise<R['__response']> {
  requireTelegramConnection(client);
  try {
    return await client.invoke(request, undefined, {
      maxRetryCount: 0,
      floodSleepThreshold: 0,
      abortSignal: signal,
    });
  } catch (error) {
    // teleproto 1.237.0 client/rpc/invoke.ts throws this exact error before
    // request.resolve, RequestState creation and sender dispatch. A generic
    // disconnect/timeout after admission cannot certify absence of an effect.
    if (
      error instanceof Error &&
      error.message === 'Cannot send requests while disconnected. Please connect first.'
    )
      throw new TelegramUnavailableError({ cause: error });
    throw error;
  }
}
