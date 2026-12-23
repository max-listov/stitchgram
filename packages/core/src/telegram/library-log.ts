import { repeatLimited } from 'stitchkit/observability';
import { Logger, LogLevel, type LogRecord } from 'teleproto/extensions/Logger';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { sessionEnded } from './failure';

/**
 * The beginnings of the library's own reports. The rest of a report can repeat an error text or a request, so only
 * these words reach the log. A report that is not here is counted as "other".
 */
const known = new RegExp(
  `^(?:${[
    'Connection to dc \\d+',
    'dc \\d+ refused the connection',
    'dc \\d+ does not know the auth key',
    'Reconnect handler failed',
    'Dropped a packet from dc \\d+',
    'Failed to handle a message from dc \\d+',
    'Failed to read result',
    'Telegram is having internal issues',
    'CONNECTION_NOT_INITED',
    'help\\.[Gg]etConfig failed',
    'updates\\.get(?:Channel)?Difference(?: for \\d+)? failed',
    'Cannot (?:resolve|backfill|reset)',
    'Saved update state is invalid',
    'Failed to save update state',
    'session\\.processEntities failed',
    'Error while resolving channel entity',
    'Error (?:in|during|handling|dispatching|building|resolving|arming)',
    'Got error while trying to finish init message',
  ].join('|')})`,
);
const waiting =
  /^(?:Sleeping for|Telegram limits \w+ speed for accounts without Premium, waiting) (\d+)s\b(?:.*\(Caused by ([\w.]{1,80})\))?/;
/** The library writes an answer of Telegram as `401: AUTH_KEY_UNREGISTERED (caused by …)`. */
const answered = /\b\d{3}: ([A-Z][A-Z0-9_]{1,63}) \(caused by /;
const network =
  /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EPIPE)\b|\btimed out\b/;

/** Sends what the Telegram library has to say to the service log, as facts and never as its own text. */
export function libraryLogger(account: string): Logger {
  const log = createLogger('stitchgram:teleproto');
  // During an outage the library repeats one report with every attempt.
  const limited = repeatLimited(log);
  // The library tells about a wait at the info level. Its other information is dropped below.
  const logger = new Logger(LogLevel.INFO);
  logger.handler = ({ level, message, error }: LogRecord) => {
    const wait = waiting.exec(message);
    if (wait)
      return log.warn('Telegram asked to wait', {
        account,
        seconds: Number(wait[1]),
        request: wait[2],
      });
    if (level !== LogLevel.WARN && level !== LogLevel.ERROR) return;
    const code = answered.exec(message)?.[1] ?? network.exec(message)?.[0];
    if (code && sessionEnded.has(code))
      return limited.error('Telegram ended the session', { account, code });
    limited[level === LogLevel.ERROR ? 'error' : 'warn']('Telegram library report', {
      account,
      report: known.exec(message)?.[0] ?? 'other',
      code,
      ...(error === undefined ? {} : { cause: safeCause(error) }),
    });
  };
  return logger;
}
