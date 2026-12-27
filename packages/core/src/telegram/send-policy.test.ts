import { expect, test } from 'bun:test';
import { fixture, offlineClient } from '../testing/fixture-client';
import {
  assertReplyAllowed,
  guardRecipients,
  inspectOutboundPeer,
  outboundPeer,
  withApprovedRecipients,
} from './send-policy';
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

test('inspectOutboundPeer detects new personal contacts and withApprovedRecipients grants one-shot bypass only', async () => {
  await using offline = offlineClient();
  guardRecipients(offline.client, () => policy);
  const inspected = await inspectOutboundPeer(offline.client, '@sam_example');
  expect(inspected).toMatchObject({ personal: true, outsideAllowlist: true });
  await expect(outboundPeer(offline.client, '@sam_example')).rejects.toMatchObject({
    code: 'RECIPIENT_NOT_ALLOWED',
  });
  const approved = await withApprovedRecipients(() =>
    outboundPeer(offline.client, '@sam_example'),
  );
  expect(String(approved.id)).toBe(String(fixture.stranger.id));
  // Bypass is strictly scoped to the approved call.
  await expect(outboundPeer(offline.client, '@sam_example')).rejects.toMatchObject({
    code: 'RECIPIENT_NOT_ALLOWED',
  });
});
