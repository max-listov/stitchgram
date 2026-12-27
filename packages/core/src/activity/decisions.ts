import type { ChatKeyStore } from '../access/key-store';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import type { ActivityStore, AskedOwner } from './store';

const log = createLogger('stitchgram:activity');

/** What became of a write that asked, as its own record tells it. */
function decided(
  found: ReturnType<ChatKeyStore['decision']>,
  known: AskedOwner,
): AskedOwner {
  // Without its request a write can no longer be sent. One that had started has no known result.
  if (!found)
    return known.state === 'allowed'
      ? { ...known, outcome: 'unknown' }
      : { ...known, state: 'expired', code: 'APPROVAL_EXPIRED' };
  const { state, code, at } = found;
  if (state === 'waiting') return known;
  if (state === 'denied' || state === 'expired' || state === 'withdrawn')
    return { state, at, outcome: 'refused', code };
  // The end of the call comes later than the decision and does not change its time.
  return { state: 'allowed', at: known.at ?? at, outcome: state, code };
}

/**
 * Tells the record of a write that asked for the owner what the owner decided and how the write
 * ended. Requests are deleted after a week, and the journal keeps this.
 */
export function followDecisions(
  store: Pick<ActivityStore, 'openRequests' | 'settle'>,
  keys: Pick<ChatKeyStore, 'decision' | 'listen'>,
): () => void {
  function follow() {
    // The decision itself runs behind this call, so a failure here must not stop it. The next change tries again.
    try {
      for (const { id, request, asked } of store.openRequests()) {
        const next = decided(keys.decision(request), asked);
        if (next.state !== asked.state || next.outcome !== asked.outcome)
          store.settle(id, next);
      }
    } catch (error) {
      log.error('a decision was not saved in the journal', { cause: safeCause(error) });
    }
  }
  follow();
  return keys.listen(follow);
}
