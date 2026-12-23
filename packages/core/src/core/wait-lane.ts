import { AppError } from 'stitchkit/contract';

/**
 * Long waits hold no Telegram work, so they do not take slots from the operations.
 * They also must not delay a stop: closing the lane ends every wait at once.
 */
export function waitLane(limit: number) {
  let active = 0;
  let closing = new AbortController();
  const unavailable = () =>
    new AppError('APPLICATION_NOT_ACCEPTING', {
      message: 'Telegram service is busy or stopping',
      status: 503,
      retryable: true,
    });
  return {
    open() {
      closing = new AbortController();
    },
    close() {
      closing.abort();
    },
    async run<R>(
      work: (signal: AbortSignal) => Promise<R>,
      signal?: AbortSignal,
    ): Promise<R> {
      const { signal: stopping } = closing;
      if (stopping.aborted || active >= limit) throw unavailable();
      active++;
      try {
        return await work(signal ? AbortSignal.any([stopping, signal]) : stopping);
      } catch (error) {
        if (stopping.aborted) throw unavailable();
        throw error;
      } finally {
        active--;
      }
    },
  };
}
