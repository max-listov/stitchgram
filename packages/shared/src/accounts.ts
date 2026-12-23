import { z } from 'zod';

/** Selects the Telegram account of a call. Without it, the main account answers. */
export const accountHeader = 'X-StitchGram-Account';
/** The account from the service's own configuration. It always exists. */
export const MAIN_ACCOUNT = 'main';
export const accountName = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,31}$/,
    'Use up to 32 lowercase letters, digits and hyphens',
  );
