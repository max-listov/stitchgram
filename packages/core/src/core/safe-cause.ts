import { FloodWaitError, RPCError } from 'teleproto/errors';

/** Codes of the service, of Telegram and of the system are written like this. Chat text is not. */
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const CLASS = /^[A-Za-z_$][\w$]{0,63}$/;
/** Longer chains only repeat themselves. */
const DEPTH = 5;

const classOf = (error: Error) =>
  [error.constructor.name, error.name].find(
    (name) => CLASS.test(name) && name !== 'Error' && name !== 'DOMException',
  ) ?? 'Error';

/** Where an error without a code began. The text of the error comes before its frames, so it is cut off first. */
function placeOf(error: Error): string[] {
  const { stack = '', message } = error;
  const frames = stack.slice(stack.indexOf(message) + message.length);
  const place = /^\s+at .*?([\w.-]{1,64}:\d+)(?::\d+)?\)?$/m.exec(frames)?.[1];
  return place ? [`at ${place}`] : [];
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return `not an error: ${typeof error}`;
  const status: unknown = Reflect.get(error, 'status');
  const code: unknown = Reflect.get(error, 'code');
  const codes = [code, error instanceof RPCError ? error.errorMessage : undefined];
  const known =
    codes.some((value) => typeof value === 'string' && CODE.test(value)) ||
    typeof code === 'number';
  return [
    classOf(error),
    ...[status, code].filter((value) => typeof value === 'number'),
    ...codes.filter((value) => typeof value === 'string' && CODE.test(value)),
    ...(error instanceof FloodWaitError ? [`${error.seconds}s`] : []),
    ...(known ? [] : placeOf(error)),
  ].join(' ');
}

/**
 * The cause of a failure for the log: class, status and code of the error and of what is behind it, for example
 * `AppError 404 PEER_NOT_FOUND < BadRequestError 400 USERNAME_INVALID`. The text of an error can hold a chat, a phone
 * number, a message or a path, so it is never part of this. An error without a code gets its place in our code instead.
 */
export function safeCause(error: unknown): string {
  const causes: string[] = [];
  for (
    let next = error;
    next !== undefined && next !== null && causes.length < DEPTH;
    next = next instanceof Error ? next.cause : undefined
  ) {
    const inside =
      next instanceof AggregateError
        ? ` [${next.errors.slice(0, DEPTH).map(describe).join(', ')}]`
        : '';
    causes.push(describe(next) + inside);
  }
  return causes.join(' < ') || 'unknown';
}
