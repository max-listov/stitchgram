import { rawInputs, rawOutputs } from '../schemas/raw';
import { change, read } from './endpoint';

export const rawEndpoints = {
  readApi: read(
    'readApi',
    'Call one approved read-only Telegram API method that has no operation of its own. An unknown or closed method is refused.',
    rawInputs.readApi,
    rawOutputs.readApi,
  ),
  callApi: change(
    'callApi',
    'Call one approved Telegram API method that changes something; requires confirm=true. The account reply policy applies to every person in it.',
    rawInputs.callApi,
    rawOutputs.callApi,
  ),
};
