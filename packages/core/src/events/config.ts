import { readFile } from 'node:fs/promises';
import { eventConfigSchema } from '@stitchgram/shared';
import { externalPath } from '../core/paths';

/** No configuration means no subscription; malformed configured policy fails startup. */
export async function readEventConfig(file: string) {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
  const config = eventConfigSchema.parse(JSON.parse(text));
  return config.enabled
    ? { ...config, directory: externalPath(config.directory) }
    : undefined;
}
