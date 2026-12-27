import type { ActivityEntry, Approval } from '@stitchgram/shared';
import type { MacosOwnerAsks } from 'stitchkit/service-host/macos';
import type { ChatKeyStore } from '../access/key-store';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { reasonOf } from './asks';

const log = createLogger('stitchgram:programs');

/** Allow or Deny that a person pressed in another program. */
export interface OutsideDecision {
  request: Approval;
  allow: boolean;
  /** The program that brought it. */
  by: ActivityEntry['process'];
  /** Ends when that program no longer waits. */
  signal?: AbortSignal;
}

/**
 * Takes the decision. Any program of this user can send Allow, so the owner
 * confirms it in the app first. Deny sends nothing to Telegram and needs no confirmation.
 *
 * False means that the owner could not be asked. Without a confirmation the write waits as before.
 */
export function outsideDecision(source: {
  owner: Pick<MacosOwnerAsks, 'ask'>;
  store: Pick<ChatKeyStore, 'decision' | 'listen'>;
  decide(
    input: { id: string; allow: boolean },
    by: ActivityEntry['process'],
  ): Promise<unknown>;
}) {
  const { owner, store } = source;
  /** The question ends with the call that brought it, and also when the write was decided elsewhere meanwhile. */
  async function confirmed(request: Approval, signal: AbortSignal | undefined) {
    const over = new AbortController();
    const unlisten = store.listen(() => {
      if (store.decision(request.id)?.state !== 'waiting') over.abort();
    });
    try {
      const answer = await owner.ask(
        { key: request.id, reason: reasonOf(request) },
        { signal: signal ? AbortSignal.any([signal, over.signal]) : over.signal },
      );
      return answer === 'confirmed';
    } finally {
      unlisten();
    }
  }
  return async ({ request, allow, by, signal }: OutsideDecision) => {
    try {
      if (allow && !(await confirmed(request, signal))) return true;
    } catch (error) {
      log.warn('the owner was not asked', { cause: safeCause(error) });
      return false;
    }
    // Telegram can take long. How the write ended is told in the steps, and the caller does not wait for it.
    void source.decide({ id: request.id, allow }, by).catch((error: unknown) => {
      log.warn('the decision had no effect', { cause: safeCause(error) });
    });
    return true;
  };
}
