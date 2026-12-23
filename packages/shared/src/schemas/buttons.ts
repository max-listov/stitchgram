import { z } from 'zod';

export const telegramButtonKind = z.enum(['callback', 'reply', 'url', 'blocked']);
export type TelegramButtonKind = z.infer<typeof telegramButtonKind>;
export const telegramButtonStyle = z.enum(['primary', 'success', 'danger', 'link']);

export const telegramButton = z.strictObject({
  row: z.number().int().nonnegative(),
  col: z.number().int().nonnegative(),
  text: z.string(),
  data: z.string().optional(),
  url: z.string().optional(),
  kind: telegramButtonKind,
  source: z.enum(['rich', 'keyboard']),
  type: z.string(),
  style: telegramButtonStyle.optional(),
  icon: z.string().optional(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type TelegramButton = z.infer<typeof telegramButton>;
