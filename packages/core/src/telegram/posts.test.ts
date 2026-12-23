import { expect, test } from 'bun:test';
import { messageSchema } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { messageJson } from './posts';

function forumMessage() {
  return new Api.Message({
    id: 12,
    date: 1_700_000_000,
    peerId: new Api.PeerChannel({ channelId: bigInt(123) }),
    message: 'Release ready',
    entities: [new Api.MessageEntityBold({ offset: 0, length: 7 })],
  });
}

test('forum SDK messages preserve unavailable counters, content and raw evidence', () => {
  const message = forumMessage();
  const projected = messageJson(message);
  expect(projected.views).toBe(message.views);
  expect(projected.forwards).toBe(message.forwards);
  expect(projected.views).not.toBe(0);
  expect(projected.forwards).not.toBe(0);
  expect(projected.text).toBe('Release ready');
  expect(projected.entities).toMatchObject([{ offset: 0, length: 7 }]);
  expect(projected.raw.message).toBe(projected.text);
});

test('measured zero and positive counters remain numbers', () => {
  const message = forumMessage();
  message.views = 0;
  message.forwards = 3;
  expect(messageJson(message)).toMatchObject({ views: 0, forwards: 3 });
});

test('null or absent counters are accepted without coercing malformed values', () => {
  const projected = messageJson(forumMessage());
  for (const value of [null, undefined, 0, 4]) {
    expect(messageSchema.parse({ ...projected, views: value }).views).toBe(value);
  }
  for (const value of ['0', -1, 1.5, {}, NaN]) {
    const result = messageSchema.safeParse({ ...projected, views: value });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['views']);
  }
});
