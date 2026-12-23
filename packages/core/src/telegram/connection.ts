import { telegramConnection } from '@stitchgram/shared';
import type { TelegramClient } from 'teleproto';
import type { TelegramClientParams } from 'teleproto/client/telegramBaseClient';
import { createLogger } from '../core/logger';

// The sender owns bounded TCP dials and exponential backoff (capped at 16 s).
// A long-lived account owner must not exhaust its recovery attempts.
export const telegramConnectionOptions = {
  connectionRetries: Infinity,
  reconnectRetries: Infinity,
  autoReconnect: true,
} satisfies TelegramClientParams;

export function observeTelegramConnection(client: TelegramClient) {
  return telegramConnection.parse({
    state: client._sender?.lifecycle ?? 'disconnected',
    connected: client.connected === true,
    observedAt: new Date().toISOString(),
  });
}

/** Certifies that an effect was rejected before its SDK dispatch. */
export class TelegramUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super('Telegram transport is not connected', options);
  }
}

export function requireTelegramConnection(client: TelegramClient) {
  if (client.connected !== true) throw new TelegramUnavailableError();
}

/** Logs each loss and return of the connection once, with the time that the previous state lasted. */
export function logTelegramConnection(client: TelegramClient, account: string) {
  const log = createLogger('stitchgram:connection');
  let since = Date.now();
  let lost = false;
  const passed = () => {
    const durationMs = Date.now() - since;
    since = Date.now();
    return { account, durationMs };
  };
  client.onConnect(() => {
    log.info(lost ? 'Telegram connection restored' : 'Telegram connected', passed());
    lost = false;
  });
  client.onDisconnect(() => {
    // The service itself ends the connection when it stops.
    if (observeTelegramConnection(client).state === 'dead')
      return log.info('Telegram connection closed', passed());
    log.warn('Telegram connection lost', passed());
    lost = true;
  });
}
