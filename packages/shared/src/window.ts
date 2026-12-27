import { createContractFactory } from 'stitchkit/contract';
import { defineMacosWindow } from 'stitchkit/service-host/macos/contract';
import { z } from 'zod';

/** Every place of the window that has a name: the one list that the service, the command and the app read. */
const appWindow = defineMacosWindow({
  screens: {
    activity: 'a record by its number, or a caller for its records',
    access: 'a write that waits for you',
    service: null,
  },
  place: {
    /** One record of the journal. */
    entry: z.number().int().positive().nullable(),
    /** The records of one caller. */
    caller: z.string().nullable(),
    /** A write that waits for the owner. */
    request: z.string().nullable(),
  },
  item: {},
});
export const windowPlace = appWindow.place;
export const windowScreen = appWindow.screen;

const { defineContract } = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
});
/** The window of the app on the Mac of the service. The SDK does not have it. */
export const windowContract = defineContract(
  { prefix: 'window', scope: 'account' },
  appWindow.endpoints,
);
export type WindowPlace = z.infer<typeof windowPlace>;
export type WindowScreen = z.infer<typeof windowScreen>;
export type WindowShown = z.infer<typeof windowContract.endpoints.show.output>;
