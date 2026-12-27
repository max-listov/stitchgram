import { z } from 'zod';

export const channel = z.union([z.string().trim().min(1), z.number().int()]);
export const id = z.number().int().positive();
export const messageIds = z.array(id).min(1).max(100);
export const parseMode = z.enum(['html', 'markdown']).optional();
export const dir = z.string().trim().min(1);
export const base = z.strictObject({ channel });
export const ok = z.literal(true);
export const time = z.iso.datetime({
  offset: true,
  error: 'Write the date, the time and the offset, such as 2026-05-31T09:00:00+02:00',
});
/** An outward action that one careless call must not start. */
export const confirm = z.literal(true);
export const messageResult = z.object({ ok, messageId: id });

const purpose = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .optional()
  .describe('Why you do this, for the owner: one short phrase in their language');
/** What the caller says about the step. It reaches the journal and the owner, never Telegram. */
const step = { purpose };
type WithStep<T> =
  T extends z.ZodObject<infer Shape, infer Config>
    ? z.ZodObject<Shape & typeof step, Config>
    : never;
/** Gives every operation the same last field. */
export function operationInputs<T extends Record<string, z.ZodObject>>(
  inputs: T,
): { [K in keyof T]: WithStep<T[K]> };
export function operationInputs(inputs: Record<string, z.ZodObject>) {
  return Object.fromEntries(
    Object.entries(inputs).map(([name, input]) => [name, input.safeExtend(step)]),
  );
}
