import { environment } from '../env';

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

const COLORS: Record<Level, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};

const LABELS: Record<Level, string> = {
  debug: 'dbg',
  info: 'inf',
  warn: 'wrn',
  error: 'ERR',
};

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';

const wanted = environment.LOG_LEVEL ?? '';
/** An unknown level means info. */
const currentLevel =
  Object.entries(LEVELS).find(([level]) => level === wanted)?.[1] ?? LEVELS.info;
/** A file or a system journal gets plain text. */
const paint = (style: string, text: string) =>
  process.stdout.isTTY ? `${style}${text}${RESET}` : text;

const pad = (value: number, width = 2) => String(value).padStart(width, '0');
/** Local date and time, as the person who reads the log sees them on this computer. */
function ts(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function fmt(
  level: Level,
  scope: string,
  msg: string,
  data?: Record<string, unknown>,
): string {
  const dataStr = data ? ` ${paint(DIM, JSON.stringify(data))}` : '';
  return `${paint(DIM, ts())} ${paint(COLORS[level], LABELS[level])} ${paint(BOLD, scope)} ${msg}${dataStr}`;
}

/**
 * The log tells about the life of the service and the causes of failures. Who did what is in the activity journal.
 * No chat, person, message, file name or error text goes into `data`: describe an error with `safeCause`.
 */
export function createLogger(scope: string) {
  const write =
    (level: Level, print: (line: string) => void) =>
    (msg: string, data?: Record<string, unknown>) => {
      if (currentLevel <= LEVELS[level]) print(fmt(level, scope, msg, data));
    };
  return {
    debug: write('debug', (line) => console.log(line)),
    info: write('info', (line) => console.log(line)),
    warn: write('warn', (line) => console.warn(line)),
    error: write('error', (line) => console.error(line)),
  };
}
