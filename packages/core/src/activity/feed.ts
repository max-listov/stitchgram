import { type ActivitySnapshot, activityLiveContract } from '@stitchgram/shared';
import { createLiveFeed } from 'stitchkit/live';
import { implement } from 'stitchkit/server';

/** A burst of calls becomes one item. */
const SETTLE_MS = 80;
/** The Telegram connection has no single change event, so state is compared on this interval. */
const REFRESH_MS = 5_000;

export function activityFeed(source: {
  snapshot(): ActivitySnapshot;
  listen(listener: () => void): () => void;
  /** Returns a value that changes with the state shown next to the entries. */
  state(): string;
}) {
  const feed = createLiveFeed<ActivitySnapshot, ActivitySnapshot>({
    state: source.snapshot,
    // Each change is the whole snapshot, so a slow reader needs only the last one.
    key: () => 'snapshot',
  });
  let settle: ReturnType<typeof setTimeout> | undefined;
  let state = source.state();

  function push() {
    if (feed.readers === 0) return;
    settle ??= setTimeout(() => {
      settle = undefined;
      feed.publish(source.snapshot());
    }, SETTLE_MS);
  }
  const unlisten = source.listen(push);
  const refresh = setInterval(() => {
    if (feed.readers === 0) return;
    const next = source.state();
    if (next === state) return;
    state = next;
    push();
  }, REFRESH_MS);
  refresh.unref();

  return {
    service: implement(activityLiveContract, { watch: () => feed.open() }),
    close() {
      unlisten();
      clearInterval(refresh);
      clearTimeout(settle);
      feed.close();
    },
  };
}
