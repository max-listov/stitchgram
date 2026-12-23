import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  jsonDocumentSchema,
  postMetaSchema,
  publishEventsSchema,
} from '@stitchgram/shared';
import { writeFileAtomicSync } from 'stitchkit/files';
import type { z } from 'zod';
import { notUsable } from '../core/errors';
import { externalPath } from '../core/paths';
export type PostMeta = z.infer<typeof postMetaSchema>;
export function readMeta(dir: string): PostMeta {
  const path = join(externalPath(dir), 'meta.json');
  if (!existsSync(path)) throw notUsable('METADATA_NOT_FOUND');
  const meta = postMetaSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  for (const file of meta.media) {
    if (isAbsolute(file)) throw notUsable('METADATA_MEDIA_INVALID');
    const target = externalPath(join(dir, file));
    if (!existsSync(target)) throw notUsable('METADATA_MEDIA_NOT_FOUND');
    const remainder = relative(realpathSync(dir), realpathSync(target));
    if (remainder === '..' || remainder.startsWith(`..${sep}`) || isAbsolute(remainder))
      throw notUsable('METADATA_MEDIA_INVALID');
  }
  return meta;
}
export function updateMeta(dir: string, updates: Record<string, unknown>): void {
  const path = join(externalPath(dir), 'meta.json');
  if (!existsSync(path)) throw notUsable('METADATA_NOT_FOUND');
  const current = jsonDocumentSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const next = jsonDocumentSchema.parse({ ...current, ...updates });
  postMetaSchema.parse(next);
  writeFileAtomicSync(path, `${JSON.stringify(next, null, 2)}\n`);
}
export function writePublishEvent(dir: string, event: Record<string, unknown>): void {
  const path = join(externalPath(dir), 'publish.json');
  const current = existsSync(path)
    ? publishEventsSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    : {};
  const next = publishEventsSchema.parse({
    ...current,
    last: event,
    events: [...('events' in current ? (current.events ?? []) : []), event],
  });
  writeFileAtomicSync(path, `${JSON.stringify(next, null, 2)}\n`);
}
