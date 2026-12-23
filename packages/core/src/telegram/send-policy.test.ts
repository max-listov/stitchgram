import { expect, test } from 'bun:test';
import { assertReplyAllowed } from './send-policy';
import type { WatchConfig } from './watch-config';

const policy: WatchConfig = {
  enabled: false,
  wakeTarget: '',
  wakeOn: 'private',
  until: new Date(0).toISOString(),
  replyGuard: true,
  replyAllowlist: [{ id: 123, note: 'test recipient' }],
};
test('resolved recipient guard refuses DMs across all send transports', () => {
  expect(() => assertReplyAllowed(policy, { id: 456 }, true)).toThrow(
    expect.objectContaining({ code: 'RECIPIENT_NOT_ALLOWED' }),
  );
  expect(() => assertReplyAllowed(policy, { id: 123 }, true)).not.toThrow();
  expect(() => assertReplyAllowed(policy, { id: 456, self: true }, true)).not.toThrow();
  expect(() => assertReplyAllowed(policy, { id: 456 }, false)).not.toThrow();
  expect(() =>
    assertReplyAllowed({ ...policy, replyGuard: false }, { id: 456 }, true),
  ).not.toThrow();
});
