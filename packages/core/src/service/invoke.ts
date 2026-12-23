import { MAIN_ACCOUNT, telegramContract } from '@stitchgram/shared';
import {
  BoundedAdmissionRefusalError,
  BoundedOperationWaitError,
} from 'stitchkit/application';
import { AppError } from 'stitchkit/contract';
import { FloodWaitError } from 'teleproto/errors';
import { z } from 'zod';
import { HttpError } from '../core/errors';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { TelegramUnavailableError } from '../telegram/connection';
import { classifyMtprotoFailure, endsSession, refusalReason } from '../telegram/failure';

const log = createLogger('stitchgram:operations');
type Operation = keyof typeof telegramContract.endpoints;
export type OperationRunner = <R>(
  work: (signal: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
) => Promise<R>;
export function operationInvoker(
  run: OperationRunner,
  {
    account = MAIN_ACCOUNT,
    beforeEffect,
  }: { account?: string; beforeEffect?: () => void } = {},
) {
  return async function invoke<T>(
    name: Operation,
    schema: z.ZodType<T>,
    work: (signal: AbortSignal) => Promise<unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const started = Date.now();
    try {
      return await run(async (active) => {
        active.throwIfAborted();
        if (telegramContract.endpoints[name].meta.externalEffect) beforeEffect?.();
        return schema.parse(await work(active));
      }, signal);
    } catch (error) {
      const failure = failureFor(name, error, signal?.aborted === true);
      report(failure, error, {
        operation: name,
        account,
        durationMs: Date.now() - started,
      });
      throw failure;
    }
  };
}

/** One line for each failed operation. An error is for the operator to look at, a warning is an answer that the caller can act on. */
function report(
  failure: AppError,
  error: unknown,
  call: { operation: Operation; account: string; durationMs: number },
) {
  const ended = endsSession(error);
  const level =
    ended || failure.status >= 500 || failure.code === 'TELEGRAM_WRITE_OUTCOME_UNKNOWN'
      ? 'error'
      : failure.code === 'REQUEST_ABORTED'
        ? 'info'
        : 'warn';
  log[level](
    ended
      ? 'operation failed: Telegram ended the session, sign in again'
      : 'operation failed',
    {
      ...call,
      code: failure.code,
      ...(error instanceof FloodWaitError ? { waitSeconds: error.seconds } : {}),
      cause: safeCause(error),
    },
  );
}

/** The answer to the caller. It has a stable code and a fixed text; the log has the cause. */
function failureFor(name: Operation, error: unknown, aborted: boolean): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof TelegramUnavailableError)
    return new AppError('TELEGRAM_UNAVAILABLE', {
      message: 'Telegram is reconnecting; no operation was dispatched',
      status: 503,
      retryable: true,
    });
  if (error instanceof HttpError)
    return new AppError(error.code, {
      message: error.message,
      status: error.status,
      retryable: false,
    });
  if (error instanceof BoundedAdmissionRefusalError)
    return new AppError('APPLICATION_NOT_ACCEPTING', {
      message: 'Telegram service is busy or stopping',
      status: 503,
    });
  if (error instanceof BoundedOperationWaitError && error.reason === 'timed-out')
    return new AppError('REQUEST_TIMEOUT', {
      message: 'Operation wait timed out',
      status: 408,
      retryable: false,
    });
  if (error instanceof BoundedOperationWaitError || aborted)
    return new AppError('REQUEST_ABORTED', {
      message: 'Operation was cancelled',
      status: 499,
      retryable: false,
    });
  const failure = classifyMtprotoFailure(error);
  if (failure.kind === 'retry-after')
    return new AppError('TELEGRAM_RETRY_AFTER', {
      message: 'Telegram refused this attempt; wait before retrying',
      status: 429,
      details: { retryAfterMs: failure.retryAfterMs },
      retryable: true,
    });
  const { externalEffect } = telegramContract.endpoints[name].meta;
  if (failure.kind === 'permanent') {
    const reason = refusalReason(error);
    return new AppError(
      externalEffect ? 'TELEGRAM_WRITE_REFUSED' : 'TELEGRAM_READ_REFUSED',
      {
        message: `Telegram refused this ${externalEffect ? 'write' : 'read'}${reason ? `: ${reason}` : ''}`,
        status: 400,
        retryable: false,
        ...(reason ? { details: { reason } } : {}),
      },
    );
  }
  if (externalEffect)
    return new AppError('TELEGRAM_WRITE_OUTCOME_UNKNOWN', {
      message: 'Operation outcome unknown; inspect destination before repeating',
      status: 409,
      retryable: false,
    });
  if (error instanceof z.ZodError)
    return new AppError('INVALID_PROVIDER_RESULT', {
      message: 'Provider returned an invalid result',
      status: 500,
    });
  return new AppError('TELEGRAM_OPERATION_FAILED', {
    message: 'Telegram operation failed',
    status: 502,
    retryable: false,
  });
}
