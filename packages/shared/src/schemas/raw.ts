import { z } from 'zod';
import { confirm, ok, operationInputs } from './common';

const method = z
  .string()
  .regex(/^[a-z]+\.[A-Za-z0-9]+$/)
  .describe('Telegram API method, for example messages.getDialogFilters');
const params = z
  .record(z.string(), z.json())
  .default({})
  .describe(
    'Method fields. Peers are names or numeric IDs, long numbers are strings, bytes are base64, nested objects carry their type in _.',
  );
export const rawInputs = operationInputs({
  readApi: z.strictObject({ method, params }),
  callApi: z.strictObject({ method, params, confirm }),
});
const result = z.object({ ok, method: z.string(), result: z.json() });
export const rawOutputs = { readApi: result, callApi: result };
