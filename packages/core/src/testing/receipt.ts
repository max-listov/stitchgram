import type bigInt from 'big-integer';
import { Api } from 'teleproto';

/** A send receipt must identify this request's outgoing message in the granted bot. */
export function sentMessageId(
  sent: Api.TypeUpdates,
  peer: string,
  randomId: bigInt.BigInteger,
) {
  if (sent instanceof Api.UpdateShortSentMessage) return sent.id;
  if (!('updates' in sent)) throw new Error('TELEGRAM_SEND_RECEIPT_UNAVAILABLE');
  const mapped = sent.updates.find(
    (u) => u instanceof Api.UpdateMessageID && u.randomId?.equals(randomId),
  );
  if (!(mapped instanceof Api.UpdateMessageID))
    throw new Error('TELEGRAM_SEND_RECEIPT_UNAVAILABLE');
  for (const u of sent.updates)
    if (
      u instanceof Api.UpdateNewMessage &&
      u.message instanceof Api.Message &&
      u.message.out &&
      u.message.peerId instanceof Api.PeerUser &&
      String(u.message.peerId.userId) === peer &&
      u.message.id === mapped.id
    )
      return mapped.id;
  throw new Error('TELEGRAM_SEND_RECEIPT_UNAVAILABLE');
}
