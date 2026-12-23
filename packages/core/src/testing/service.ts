import { testAdminContract, testRunnerContract } from '@stitchgram/shared';
import { AppError, implement } from 'stitchkit/server';
import type { TelegramClient } from 'teleproto';
import { z } from 'zod';
import type { OperationRunner } from '../service/invoke';
import { observeTelegramConnection } from '../telegram/connection';
import { TestRefusal, type TestStore } from './store';
import { testingTelegram } from './telegram';

const identity = z.object({ kind: z.literal('bot'), grantId: z.string() });
export function testingServices(
  client: TelegramClient,
  store: TestStore,
  run: OperationRunner = async (work, signal) =>
    work(signal ?? new AbortController().signal),
) {
  const telegram = testingTelegram(client, store);
  async function safe<T>(work: () => T | Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof TestRefusal)
        throw new AppError(e.code, { message: e.message, status: e.status });
      throw e;
    }
  }
  const grantId = (principal: unknown) => identity.parse(principal).grantId;
  return {
    testAdmin: implement(testAdminContract, {
      grants: () => store.list(),
      issue: ({ input }) => safe(() => run(() => telegram.issue(input))),
      update: ({ input }) => safe(() => store.update(input)),
      revoke: ({ input }) => safe(() => store.revoke(input.id, input.operator)),
      audit: ({ input }) => safe(() => store.audit(input.id)),
    }),
    test: implement(testRunnerContract, {
      status: ({ principal }) =>
        safe(() => ({
          ...store.current(grantId(principal)),
          connection: observeTelegramConnection(client),
        })),
      receipt: ({ principal, input }) =>
        safe(() => store.receipt(grantId(principal), input.actionKey)),
      run: (ctx) =>
        safe(() =>
          run(
            (signal) => telegram.run(grantId(ctx.principal), ctx.input, signal),
            ctx.signal ?? ctx.req?.signal,
          ),
        ),
    }),
  };
}
