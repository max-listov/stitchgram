import { keepServiceLogShort } from 'stitchkit/local-service';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { serviceLogPath } from '../macos/service-log';

// The service imports this module before any other, because a module can create files while it loads.
process.umask(0o077);
keepServiceLogShort({
  path: serviceLogPath(),
  // A full disk or a closed output must not end the service.
  onError: (error) =>
    createLogger('stitchgram:log').warn('the service log could not be shortened', {
      cause: safeCause(error),
    }),
});
