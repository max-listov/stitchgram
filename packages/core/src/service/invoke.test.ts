import { expect, test } from 'bun:test';
import { messageSchema } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { BoundedOperationWaitError } from 'stitchkit/application';
import { AppError } from 'stitchkit/contract';
import { Api } from 'teleproto';
import { FloodWaitError, RPCError } from 'teleproto/errors';
import { z } from 'zod';
import { messageJson } from '../telegram/messages';
import { operationInvoker } from './invoke';

test('published failure vocabulary preserves MTProto refusal certainty and wait, with no automatic replay', async () => {
  const schema = z.object({ ok: z.boolean() });
  let calls = 0;
  const request = new Api.messages.GetDialogs({
    offsetDate: 0,
    offsetId: 0,
    offsetPeer: new Api.InputPeerEmpty(),
    limit: 1,
    hash: bigInt.zero,
  });
  const invoke = operationInvoker((work) => work(new AbortController().signal));
  for (const { error, code, retryable, status } of [
    {
      error: new FloodWaitError({ request, capture: 7 }),
      code: 'TELEGRAM_RETRY_AFTER',
      retryable: true,
      status: 429,
    },
    {
      error: new RPCError('PRIVATE_PROVIDER_REFUSAL', request, 403),
      code: 'TELEGRAM_WRITE_REFUSED',
      retryable: false,
      status: 400,
    },
    {
      error: new RPCError('PRIVATE_PROVIDER_TIMEOUT', request, 500),
      code: 'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
      retryable: false,
      status: 409,
    },
    {
      error: new RPCError('BOT_RESPONSE_TIMEOUT', request, 400),
      code: 'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
      retryable: false,
      status: 409,
    },
    {
      error: new Error('PRIVATE_PROVIDER_DISCONNECT'),
      code: 'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
      retryable: false,
      status: 409,
    },
  ]) {
    try {
      await invoke('sendMessage', schema, async () => {
        calls++;
        throw error;
      });
      throw new Error('refusal missing');
    } catch (failure) {
      if (!(failure instanceof AppError)) throw failure;
      expect(failure.code).toBe(code);
      expect(failure.status).toBe(status);
      expect(failure.retryable).toBe(retryable);
      expect(JSON.stringify(failure.toJSON())).not.toContain('PRIVATE_PROVIDER');
      if (code === 'TELEGRAM_RETRY_AFTER')
        expect(failure.details).toEqual({ retryAfterMs: 7000 });
    }
  }
  expect(calls).toBe(5);
});

test("a refusal names Telegram's reason only from the known list, for reads and writes", async () => {
  const invoke = operationInvoker((work) => work(new AbortController().signal));
  const request = new Api.help.GetConfig();
  const refused = (name: 'sendMessage' | 'listMembers', message: string) =>
    invoke(name, z.unknown(), async () => {
      throw new RPCError(message, request, 400);
    }).catch((error: unknown) => error);
  expect(await refused('listMembers', 'CHAT_ADMIN_REQUIRED')).toMatchObject({
    code: 'TELEGRAM_READ_REFUSED',
    status: 400,
    retryable: false,
    details: { reason: 'CHAT_ADMIN_REQUIRED' },
  });
  expect(await refused('sendMessage', 'USER_PRIVACY_RESTRICTED')).toMatchObject({
    code: 'TELEGRAM_WRITE_REFUSED',
    details: { reason: 'USER_PRIVACY_RESTRICTED' },
  });
  const unknown = await refused('listMembers', 'PRIVATE_PROVIDER_DETAIL');
  expect(unknown).toMatchObject({
    code: 'TELEGRAM_READ_REFUSED',
    message: 'Telegram refused this read',
  });
  expect(JSON.stringify(unknown)).not.toContain('PRIVATE_PROVIDER');
});

test('caller cancellation and a wait timeout have distinct nonretryable outcomes', async () => {
  for (const reason of ['cancelled', 'timed-out'] satisfies (
    | 'cancelled'
    | 'timed-out'
  )[]) {
    const invoke = operationInvoker(async () => {
      throw new BoundedOperationWaitError(reason);
    });
    try {
      await invoke('getMessages', z.object({ ok: z.boolean() }), async () => ({
        ok: true,
      }));
      throw new Error('refusal missing');
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      expect(error.code).toBe(
        reason === 'cancelled' ? 'REQUEST_ABORTED' : 'REQUEST_TIMEOUT',
      );
      expect(error.retryable).toBe(false);
    }
  }
});

test('malformed message counters remain an invalid provider result and are not replayed', async () => {
  const valid = messageJson(
    new Api.Message({
      id: 12,
      date: 1_700_000_000,
      peerId: new Api.PeerChannel({ channelId: bigInt(123) }),
      message: 'Release ready',
    }),
  );
  const invoke = operationInvoker((work) => work(new AbortController().signal));
  let calls = 0;
  try {
    await invoke('getMessages', messageSchema, async () => {
      calls++;
      return { ...valid, views: 'PRIVATE_PROVIDER_INVALID_COUNTER' };
    });
    throw new Error('invalid result accepted');
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    expect(error.code).toBe('INVALID_PROVIDER_RESULT');
    expect(error.retryable).not.toBe(true);
    expect(JSON.stringify(error.toJSON())).not.toContain('PRIVATE_PROVIDER');
  }
  expect(calls).toBe(1);
});
