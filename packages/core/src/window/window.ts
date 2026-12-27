import { type Approval, type WindowPlace, windowContract } from '@stitchgram/shared';
import { implement } from 'stitchkit/server';
import { createMacosWindowAsks } from 'stitchkit/service-host/macos';
import type { ActivityStore } from '../activity/store';
import { commandPrefix } from '../core/paths';
import { itemOf, type Known, placeOf, requestPlace } from './places';

/** Carries what somebody wants to see to the window of the app, and its answer back. */
export function appWindow(source: {
  store: Pick<ActivityStore, 'get' | 'callers'>;
  /** Writes that wait for the owner. */
  approvals(): Approval[];
}) {
  const known: Known = {
    entry: (id) => source.store.get(id),
    callers: () => source.store.callers(),
    approvals: source.approvals,
  };
  const window = createMacosWindowAsks<WindowPlace>({
    describe: ({ screen }) => screen,
    startHint: `Install and open it: ${commandPrefix} app install`,
  });
  const ended = new AbortController();
  return {
    /** Shows a waiting write to a person who asked for it, before the other windows. */
    showRequest: (id: string) => window.show(requestPlace(id), { front: true }),
    service: implement(windowContract, {
      async show({ input: { screen, item, front } }) {
        const place = screen === undefined ? null : placeOf(screen, item, known);
        const shown = await window.show(place, { front });
        return {
          stands: shown.stands,
          screen: shown.place?.screen ?? null,
          item: shown.place && itemOf(shown.place, known),
        };
      },
      asks: ({ signal }) =>
        window.listen(signal ? AbortSignal.any([signal, ended.signal]) : ended.signal),
      tell({ input }) {
        window.tell(input);
        return { ok: true as const };
      },
    }),
    /** The app listens for as long as it runs, and that would delay a clean stop. */
    close: () => ended.abort(),
  };
}
export type AppWindow = ReturnType<typeof appWindow>;
