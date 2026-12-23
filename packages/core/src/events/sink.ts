import { createHash } from 'node:crypto';
import {
  type EnabledEventConfig,
  eventAckSchema,
  type TelegramEvent,
} from '@stitchgram/shared';
import { createHttpClient } from 'stitchkit';
import type { DirectoryInboxDelivery } from 'stitchkit/application';

/** The receiver must deduplicate this key before effects and echo its durable acknowledgement. */
export function createEventSink(config: EnabledEventConfig) {
  const url = new URL(config.sink.url);
  return async (delivery: DirectoryInboxDelivery<TelegramEvent>) => {
    if (!delivery.identity) throw new Error('Programmatic event identity is required');
    const deliveryKey = createHash('sha256')
      .update(
        JSON.stringify([
          config.consumerKey,
          delivery.identity.source,
          delivery.identity.key,
        ]),
      )
      .digest('hex');
    const client = createHttpClient({
      baseUrl: url.origin,
      timeout: config.sink.timeoutMs,
      retry: { limit: 0 },
      headers: {
        'Idempotency-Key': deliveryKey,
        ...(config.sink.token ? { Authorization: `Bearer ${config.sink.token}` } : {}),
      },
    });
    const result = await client.post<unknown>(
      url.pathname + url.search,
      {
        deliveryKey,
        identity: delivery.identity,
        entry: delivery.entry,
      },
      { signal: delivery.signal },
    );
    const ack = eventAckSchema.parse(result);
    if (ack.deliveryKey !== deliveryKey)
      throw new Error('Consumer acknowledgement key does not match');
  };
}
