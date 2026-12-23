import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { tidyServiceLog } from '../macos/service-log';

/** A full disk or a closed output must not end the service. */
export function keepLogPrivate() {
  try {
    tidyServiceLog();
  } catch (error) {
    createLogger('stitchgram:log').warn(
      'the service log could not be made private or shorter',
      { cause: safeCause(error) },
    );
  }
}

// The service imports this module before any other, because a module can create files while it loads.
process.umask(0o077);
keepLogPrivate();
