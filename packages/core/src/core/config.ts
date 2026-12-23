import { defineEnv, secret } from 'stitchkit/env';
import { readEnvFile } from 'stitchkit/env/file';
import { z } from 'zod';
import { runtimePath } from './paths';

export const serviceEnv = defineEnv({
  TG_API_ID: z.coerce.number().int().positive(),
  TG_API_HASH: secret(z.string().trim().min(1)),
  API_HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3033),
  /** Empty means a key that the service makes itself. */
  API_AUTH_TOKEN: secret(z.string().trim().default('')),
});

const env = serviceEnv.load({
  file: readEnvFile(runtimePath('.env')),
});

export const config = {
  apiId: env.TG_API_ID,
  apiHash: env.TG_API_HASH,
  apiHost: env.API_HOST,
  apiPort: env.API_PORT,
  apiAuthToken: env.API_AUTH_TOKEN,
};
