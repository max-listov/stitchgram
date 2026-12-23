import type { RuntimeContext } from 'stitchkit/contract';
import { z } from 'zod';

/** Who makes a call. Every check asks for the kind it needs, so a new kind of key starts with no access. */
export const principalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('operator') }),
  z.object({ kind: z.literal('bot'), grantId: z.string() }),
  z.object({ kind: z.literal('chats'), keyId: z.string() }),
]);
export type Principal = z.infer<typeof principalSchema>;
export const principalOf = (ctx: RuntimeContext): Principal | null =>
  principalSchema.safeParse(ctx.principal).data ?? null;
