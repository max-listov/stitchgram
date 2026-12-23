import { expect, test } from 'bun:test';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { sentMessageId } from './receipt';

test('send receipts require exact randomId, granted peer and an outgoing message', () => {
  const randomId = bigInt(17);
  const message = new Api.Message({
    id: 99,
    date: 1700000000,
    out: true,
    peerId: new Api.PeerUser({ userId: bigInt(123) }),
    message: 'fixture',
  });
  const mapping = new Api.UpdateMessageID({ id: 99, randomId });
  const receipt = () =>
    new Api.Updates({
      date: 1700000000,
      seq: 1,
      users: [],
      chats: [],
      updates: [mapping, new Api.UpdateNewMessage({ message, pts: 1, ptsCount: 1 })],
    });
  expect(sentMessageId(receipt(), '123', randomId)).toBe(99);
  expect(() => sentMessageId(receipt(), '456', randomId)).toThrow(
    'TELEGRAM_SEND_RECEIPT_UNAVAILABLE',
  );
  expect(() => sentMessageId(receipt(), '123', bigInt(18))).toThrow(
    'TELEGRAM_SEND_RECEIPT_UNAVAILABLE',
  );
  message.out = false;
  expect(() => sentMessageId(receipt(), '123', randomId)).toThrow(
    'TELEGRAM_SEND_RECEIPT_UNAVAILABLE',
  );
});
