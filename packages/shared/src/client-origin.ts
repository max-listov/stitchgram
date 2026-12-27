import { z } from 'zod';

/** Carries caller-declared attribution. It never grants or changes access. */
export const clientOriginHeader = 'X-StitchGram-Client';

const label = z.string().trim().min(1).max(200);
export const clientOrigin = z.strictObject({
  /** Program that made the call. */
  app: label.max(80),
  via: z.enum(['cli', 'sdk', 'app']),
  version: label.max(40).optional(),
  host: label.optional(),
  user: label.optional(),
  /** Agent runtime or terminal that started the program. */
  harness: label.max(80).optional(),
  /** Address or ID of the session in that runtime. */
  session: label.optional(),
  /** ID of the conversation in that runtime. It stays the same when the session has a name of its own. */
  conversation: label.optional(),
  /** Working directory of the caller on its own machine. */
  cwd: z.string().min(1).max(1024).optional(),
});
export type ClientOrigin = z.infer<typeof clientOrigin>;

export function encodeClientOrigin(origin: ClientOrigin): string {
  return encodeURIComponent(JSON.stringify(clientOrigin.parse(origin)));
}

/** Returns null for an absent or malformed label: attribution cannot fail a call. */
export function decodeClientOrigin(value: string | null): ClientOrigin | null {
  if (!value || value.length > 8192) return null;
  try {
    return clientOrigin.safeParse(JSON.parse(decodeURIComponent(value))).data ?? null;
  } catch {
    return null;
  }
}
