import { AppError } from 'stitchkit/contract';
import { type Conversation, cancelled } from './conversation';

/**
 * Runs work that asks a person, and shows its failure in words. The process ends with the work, at once:
 * the sign-in library leaves a timer of 30 seconds behind.
 */
export async function untilEnded(
  start: (end: () => void, signal: AbortSignal) => Conversation,
  work: (person: Conversation, signal: AbortSignal) => Promise<void>,
): Promise<never> {
  const ended = new AbortController();
  const end = () => ended.abort(cancelled());
  const person = start(end, ended.signal);
  // The first signal ends the questions, so a stopped service starts again. The second one ends the program.
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(name, () => (ended.signal.aborted ? process.exit(130) : end()));
  // A closed terminal refuses the text. The work still finishes.
  for (const output of [process.stdout, process.stderr]) output.on('error', () => {});
  try {
    await work(person, ended.signal);
  } catch (error) {
    const known = AppError.is(error) ? error : null;
    try {
      person.show({
        show: 'failed',
        code: known?.code ?? 'FAILED',
        message: error instanceof Error ? error.message : String(error),
        hint: known?.hint ?? null,
      });
    } finally {
      process.exit(1);
    }
  }
  process.exit(0);
}
