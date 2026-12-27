import { join } from 'node:path';
import { foldersOf } from '../core/paths';

/** launchd opens this file for the output of the service. */
export const serviceLogPath = (home?: string) =>
  join(foldersOf(home).state, 'service.log');
