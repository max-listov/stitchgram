import { expect, test } from 'bun:test';
import bigInt from 'big-integer';
import { AppError } from 'stitchkit/contract';
import { Api, TelegramClient } from 'teleproto';
import { _MessagesIter } from 'teleproto/client/messages';
import type { Entity, EntityLike } from 'teleproto/define';
import { StringSession } from 'teleproto/sessions';
import { guardRecipients } from '../telegram/send-policy';
import { copyService } from './copy';

test('interrupted copy preserves completed batch and identifies uncertain batch without retry', async () => {
  const messages = Array.from(
    { length: 51 },
    (_, index) =>
      new Api.Message({
        id: 51 - index,
        date: 1700000000,
        peerId: new Api.PeerUser({ userId: bigInt(123) }),
        message: 'fixture',
      }),
  );
  class FixtureMessages extends _MessagesIter {
    override async *[Symbol.asyncIterator]() {
      yield* messages;
    }
  }
  const entity = new Api.User({ id: bigInt(123), self: true });
  class FixtureClient extends TelegramClient {
    override getEntity(input: EntityLike): Promise<Entity>;
    override getEntity(input: EntityLike[]): Promise<Entity[]>;
    override async getEntity(
      input: EntityLike | EntityLike[],
    ): Promise<Entity | Entity[]> {
      return Array.isArray(input) ? input.map(() => entity) : entity;
    }
    override iterMessages() {
      return new FixtureMessages(this);
    }
  }
  const client = new FixtureClient(new StringSession(''), 1, 'fixture', {});
  guardRecipients(client, () => ({
    enabled: false,
    wakeTarget: '',
    wakeOn: 'private',
    until: new Date(0).toISOString(),
    replyGuard: true,
    replyAllowlist: [],
  }));
  let calls = 0;
  const service = copyService(client, async (p) => {
    calls++;
    if (calls === 2) throw new Error('private-provider-cause');
    return { ok: true, forwarded: p.messageIds, dropAuthor: p.dropAuthor };
  });
  try {
    let failure: unknown;
    try {
      await service.copyChannel({
        from: 'me',
        to: 'me',
        confirm: true,
        limit: 51,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AppError);
    if (!(failure instanceof AppError)) throw new Error('Expected copy refusal');
    expect(failure.status).toBe(409);
    expect(failure.retryable).toBe(false);
    expect(failure.details).toEqual({
      total: 51,
      forwarded: 50,
      failedBatch: [51],
    });
    expect(failure.cause).toBeInstanceOf(Error);
    expect(JSON.stringify(failure.toJSON())).not.toContain('private-provider-cause');
    expect(calls).toBe(2);
  } finally {
    await client.destroy();
  }
});
