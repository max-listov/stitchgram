import type { SessionProblem } from '@stitchgram/shared';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { sessionRejection } from '../core/session';

const log = createLogger('stitchgram:accounts');
const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 5 * 60_000;

export type AccountState = 'connecting' | 'ready' | 'failed';
interface Startable {
  start(): Promise<unknown>;
  shutdown(): Promise<unknown>;
}

/**
 * Keeps one additional account running beside the service. Its start can take forever,
 * so nothing waits for it, and a failure stays its own.
 */
export function backgroundAccount(options: {
  name: string;
  /** A failed application cannot start again, so each attempt gets a new one. */
  create(signal: AbortSignal): Promise<Startable>;
  pauseMs?: number;
}) {
  const stopping = new AbortController();
  let state: AccountState = 'connecting';
  let problem: SessionProblem | null = null;
  let app: Startable | undefined;

  async function attempts() {
    let pause = options.pauseMs ?? FIRST_PAUSE_MS;
    while (!stopping.signal.aborted) {
      state = 'connecting';
      const started = Date.now();
      try {
        app = await options.create(stopping.signal);
        await app.start();
        state = 'ready';
        log.info('account is ready', { account: options.name });
        return;
      } catch (error) {
        state = 'failed';
        if (stopping.signal.aborted) return;
        const rejected = sessionRejection(error);
        log.error('account did not start', {
          account: options.name,
          durationMs: Date.now() - started,
          cause: safeCause(error),
          ...(rejected ? { reason: rejected.message } : { retryInMs: pause }),
        });
        if (rejected) {
          problem = rejected.code;
          return;
        }
      }
      await waitFor(pause, stopping.signal);
      pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
    }
  }
  let running: Promise<void> | undefined;
  return {
    state: () => state,
    /** Why nothing tries again. Null while another attempt can still succeed. */
    problem: () => problem,
    start() {
      running ??= attempts();
    },
    async stop() {
      stopping.abort(new Error('The service is stopping'));
      await running;
      await app?.shutdown();
    },
  };
}

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
