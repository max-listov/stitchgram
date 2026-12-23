import { ALL_TRANSPORTS, type EndpointDef } from 'stitchkit/contract';
import type { z } from 'zod';

function endpoint<K extends string, I extends z.ZodType, O extends z.ZodType>(
  key: K,
  desc: string,
  input: I,
  output: O,
  effect: { readOnly?: boolean; destructive?: boolean; external?: boolean },
) {
  const path: `/${K}` = `/${key}`;
  return {
    method: 'POST',
    path,
    desc,
    input,
    output,
    expose: ALL_TRANSPORTS,
    meta: { externalEffect: effect.external === true },
    tool: {
      name: key,
      annotations: {
        readOnlyHint: effect.readOnly === true,
        destructiveHint: effect.destructive === true,
        openWorldHint: true,
      },
    },
  } satisfies EndpointDef;
}
/** Changes nothing. */
export const read = <K extends string, I extends z.ZodType, O extends z.ZodType>(
  key: K,
  desc: string,
  input: I,
  output: O,
) => endpoint(key, desc, input, output, { readOnly: true });
/** Writes only files on the service's computer. */
export const local = <K extends string, I extends z.ZodType, O extends z.ZodType>(
  key: K,
  desc: string,
  input: I,
  output: O,
) => endpoint(key, desc, input, output, {});
/** Adds something in Telegram. */
export const effect = <K extends string, I extends z.ZodType, O extends z.ZodType>(
  key: K,
  desc: string,
  input: I,
  output: O,
) => endpoint(key, desc, input, output, { external: true });
/** Changes or removes something that already exists in Telegram. */
export const change = <K extends string, I extends z.ZodType, O extends z.ZodType>(
  key: K,
  desc: string,
  input: I,
  output: O,
) => endpoint(key, desc, input, output, { external: true, destructive: true });
