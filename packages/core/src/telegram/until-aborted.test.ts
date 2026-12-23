import { expect, test } from 'bun:test';
import { untilAborted } from './client';

test('an abort ends the wait, and a later failure of the work is not an unhandled error', async () => {
  const unhandled: unknown[] = [];
  const note = (error: unknown) => unhandled.push(error);
  process.on('unhandledRejection', note);
  try {
    for (const early of [true, false]) {
      const stop = new AbortController();
      const work = Promise.withResolvers<never>();
      if (early) stop.abort(new Error('stopped'));
      const wait = untilAborted(work.promise, stop.signal);
      if (!early) stop.abort(new Error('stopped'));
      await expect(wait).rejects.toThrow('stopped');
      work.reject(new Error('the connection was lost later'));
    }
    await Bun.sleep(10);
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', note);
  }
  expect(await untilAborted(Promise.resolve('value'), new AbortController().signal)).toBe(
    'value',
  );
});
