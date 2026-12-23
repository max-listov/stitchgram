import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { AppError } from 'stitchkit/contract';
import { encode } from 'uqr';
import { environment } from '../env';
import { type Conversation, cancelled, type Mistake, validKeys } from './conversation';

const BORDER = 2;

/** Two modules in one character, with fixed colors, so a phone can read it in a dark and in a light terminal. */
export function qrLines(text: string): string[] {
  const { data } = encode(text, { border: BORDER });
  const color = (dark: boolean | undefined) => (dark ? 16 : 231);
  const lines: string[] = [];
  for (let y = 0; y < data.length; y += 2) {
    const [top = [], bottom = []] = [data[y], data[y + 1]];
    lines.push(
      `${top.map((dark, x) => `\x1b[38;5;${color(dark)};48;5;${color(bottom[x])}m▀`).join('')}\x1b[0m`,
    );
  }
  return lines;
}

const styled = (code: number, text: string) =>
  environment.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`;
const write = (text: string) => process.stdout.write(text);
export const title = (text: string) => write(`\n${styled(1, text)}\n`);
export const line = (text = '') => write(text ? `  ${text}\n` : '\n');
const done = (text: string) => write(`  ${styled(32, '✓')} ${text}\n`);

async function question(
  label: string,
  signal: AbortSignal,
  secret = false,
): Promise<string> {
  signal.throwIfAborted();
  write(`  ${label}${secret ? styled(2, ' (not shown)') : ''} `);
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!secret) write(String(chunk));
      callback();
    },
  });
  // An interface for each question: between the questions Ctrl+C ends the program as usual.
  const input = createInterface({ input: process.stdin, output, terminal: true });
  const closed = Promise.withResolvers<null>();
  const close = () => closed.resolve(null);
  input.once('close', close);
  // A closed terminal does not always end the input: the signal does.
  signal.addEventListener('abort', close, { once: true });
  try {
    const answer = await Promise.race([input.question(''), closed.promise]);
    if (answer === null) throw cancelled();
    return answer.trim();
  } finally {
    signal.removeEventListener('abort', close);
    input.close();
    if (secret) write('\n');
  }
}

async function valid(
  label: string,
  signal: AbortSignal,
  check: (text: string) => boolean,
  advice: string,
  secret = false,
) {
  for (;;) {
    const text = await question(label, signal, secret);
    if (check(text)) return text;
    line(advice);
  }
}

const advice: Record<Mistake, string> = {
  code: 'That code is not right. Try again.',
  'code-expired': 'That code is no longer valid. Enter your number again.',
  phone: 'Telegram does not know this number. Start with + and the country code.',
  password: 'That password is not right. Try again.',
};

export function terminalConversation(command: string, signal: AbortSignal): Conversation {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new AppError('TERMINAL_REQUIRED', {
      message: 'This command asks questions, so it needs a terminal.',
      status: 400,
    });
  let drawn = 0;
  const clear = () => {
    if (drawn) write(`\x1b[${drawn}A\x1b[J`);
    drawn = 0;
  };
  return {
    async keys(refused) {
      if (refused) line('Telegram did not accept these values. Copy both again.');
      else {
        line('Telegram gives every app its own two values. Get yours once:');
        line('https://my.telegram.org/apps → sign in → create an app. Any name works.');
        line();
      }
      const apiId = Number(
        await valid(
          'api_id:',
          signal,
          validKeys.apiId,
          'This is the short number from that page.',
        ),
      );
      return {
        apiId,
        apiHash: await valid(
          'api_hash:',
          signal,
          validKeys.apiHash,
          'This is the long value: 32 letters and digits.',
          true,
        ),
      };
    },
    ask(asked) {
      switch (asked.ask) {
        case 'method':
          return question(
            'Press Enter for a QR code, or type your phone number:',
            signal,
          );
        case 'phone':
          return question('Phone number:', signal);
        case 'code':
          return question(
            asked.inApp ? 'Code from the Telegram app:' : 'Code from Telegram:',
            signal,
            true,
          );
        case 'password':
          return question(
            `Your two-step verification password${asked.hint ? `, hint "${asked.hint}"` : ''}:`,
            signal,
            true,
          );
      }
    },
    show(progress) {
      if (progress.show !== 'qr') clear();
      switch (progress.show) {
        case 'qr': {
          clear();
          const { size } = encode(progress.url, { border: BORDER });
          const lines = [
            '',
            '  On your phone: Telegram → Settings → Devices → Link Desktop Device.',
            '  Point the camera at this code.',
            '',
            ...(process.stdout.columns < size + 2
              ? [
                  `  This window is too narrow for the code. It needs ${size + 2} columns.`,
                ]
              : qrLines(progress.url).map((row) => `  ${row}`)),
          ];
          write(`${lines.join('\n')}\n`);
          drawn = lines.length;
          return;
        }
        case 'scanned':
          return;
        case 'mistake':
          return line(advice[progress.about]);
        case 'signed-in':
          return done(
            progress.name ? `Signed in as ${progress.name}` : 'Telegram is connected',
          );
        case 'pausing':
          return line('Pausing the service…');
        case 'starting':
          return line('Starting the service…');
        case 'running':
          done(
            `The service ${progress.changed ? 'runs' : 'already runs'} in the background: 127.0.0.1:${progress.port}, only for this computer`,
          );
          if (progress.startsAtBoot) done('It starts again after a restart');
          else line('To start it after a restart too, run: loginctl enable-linger');
          return;
        case 'failed':
          write(
            `\n  ${styled(31, '✗')} ${progress.message}\n${progress.hint ? `    ${progress.hint}\n` : ''}\n`,
          );
          return;
        case 'manual':
          return line(
            `This system cannot keep the service running. Start it yourself: ${command} serve`,
          );
      }
    },
  };
}
