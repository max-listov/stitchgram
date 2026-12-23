import type {
  TelegramOperation,
  telegramInputs,
  telegramOutputs,
} from '@stitchgram/shared';
import type { z } from 'zod';

export type OperationInput<K extends TelegramOperation> = z.output<
  (typeof telegramInputs)[K]
>;
export type OperationOutput<K extends TelegramOperation> = z.input<
  (typeof telegramOutputs)[K]
>;
/** Which chats a list may name. Absent for the owner, who sees every chat. */
export type VisibleChats = (id: string) => boolean;
/** The complete account service. The compiler refuses an operation without an implementation. */
export type Operations = {
  [K in TelegramOperation]: (
    input: OperationInput<K>,
    signal: AbortSignal,
    visible?: VisibleChats,
  ) => Promise<OperationOutput<K>>;
};
/** Operations of one file that finish on their own and need no signal. */
export type OperationsOf<K extends TelegramOperation> = {
  [P in K]: (input: OperationInput<P>) => Promise<OperationOutput<P>>;
};
