import { createInterface } from 'node:readline';
import { AppError } from 'stitchkit/contract';

export interface ApiKeys {
  apiId: number;
  apiHash: string;
}

/** What only the person knows. */
export type Question =
  /** `refused`: Telegram did not accept the previous values. */
  | { ask: 'keys'; refused: boolean }
  /** The answer is a phone number. An empty answer means the QR code. */
  | { ask: 'method' }
  | { ask: 'phone' }
  | { ask: 'code'; inApp: boolean }
  | { ask: 'password'; hint: string | null };

export type Mistake = 'code' | 'code-expired' | 'phone' | 'password';

/** What the person sees between the questions. */
export type Progress =
  | { show: 'qr'; url: string }
  | { show: 'scanned' }
  | { show: 'mistake'; about: Mistake }
  /** `name` is null when the account was connected before. */
  | { show: 'signed-in'; name: string | null }
  | { show: 'pausing' }
  | { show: 'starting' }
  | { show: 'running'; port: number; changed: boolean; startsAtBoot: boolean }
  /** Nothing on this system can keep the service running. */
  | { show: 'manual' }
  /** The last line. `hint` says what the person can do. */
  | { show: 'failed'; code: string; message: string; hint: string | null };

/** The person during a sign-in: at a terminal, in the window of the app, or in a test. */
export interface Conversation {
  keys(refused: boolean): Promise<ApiKeys>;
  ask(question: Exclude<Question, { ask: 'keys' }>): Promise<string>;
  show(progress: Progress): void;
}

export const cancelled = () =>
  new AppError('CANCELLED', { message: 'Cancelled.', status: 400 });

export const validKeys = {
  apiId: (text: string) => /^\d{1,10}$/.test(text) && Number(text) > 0,
  apiHash: (text: string) => /^[0-9a-f]{32}$/i.test(text),
};

/**
 * The app draws the screens: one JSON line for each question or change, and one JSON line back
 * for each answer. A closed input means that the window is closed: `end` then stops the sign-in.
 */
export function appConversation(
  input: NodeJS.ReadableStream,
  write: (line: string) => void,
  end: () => void,
): Conversation {
  const reader = createInterface({ input });
  reader.once('close', end);
  const lines = reader[Symbol.asyncIterator]();
  async function answer(question: Question): Promise<unknown> {
    write(`${JSON.stringify(question)}\n`);
    const { value, done } = await lines.next();
    if (done) throw cancelled();
    return JSON.parse(value);
  }
  return {
    async keys(refused) {
      const value = await answer({ ask: 'keys', refused });
      if (value && typeof value === 'object' && 'apiId' in value && 'apiHash' in value) {
        const [apiId, apiHash] = [String(value.apiId), String(value.apiHash)];
        if (validKeys.apiId(apiId) && validKeys.apiHash(apiHash))
          return { apiId: Number(apiId), apiHash };
      }
      throw new AppError('INVALID_ANSWER', {
        message: 'The app sent no usable keys.',
        status: 400,
      });
    },
    async ask(question) {
      const value = await answer(question);
      if (typeof value !== 'string')
        throw new AppError('INVALID_ANSWER', {
          message: 'The app sent no text.',
          status: 400,
        });
      return value;
    },
    show: (progress) => write(`${JSON.stringify(progress)}\n`),
  };
}
