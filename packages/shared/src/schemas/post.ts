import { z } from 'zod';
export const jsonDocumentSchema = z.record(z.string(), z.json());
export const postMetaSchema = z
  .looseObject({
    title: z.string().optional(),
    text: z.string().default(''),
    media: z.array(z.string().trim().min(1)).default([]),
    parseMode: z.enum(['html', 'markdown']).default('html'),
    channel: z.union([z.number().int(), z.string().min(1)]).optional(),
    messageId: z.number().int().positive().optional(),
    messageIds: z.array(z.number().int().positive()).optional(),
  })
  .refine(
    (meta) => meta.text.trim().length > 0 || meta.media.length > 0,
    'metadata requires text or media',
  )
  .refine((meta) => !('photos' in meta), "Legacy meta field 'photos' is not supported");
export const publishEventsSchema = z.looseObject({
  events: z.array(jsonDocumentSchema).optional(),
  last: jsonDocumentSchema.optional(),
});
