import type { NotaryCredentials } from 'stitchkit/service-host/macos';
import { environment } from '../src/env';

/** The App Store Connect key for Apple's notary service: all three values or none. Without them the build is for a trial on this computer. */
export function notaryKey(
  env: Record<string, string | undefined> = environment,
): NotaryCredentials | null {
  const {
    STITCHGRAM_NOTARY_KEY: keyPath,
    STITCHGRAM_NOTARY_KEY_ID: keyId,
    STITCHGRAM_NOTARY_ISSUER: issuer,
  } = env;
  if (!keyPath && !keyId && !issuer) return null;
  if (!keyPath || !keyId || !issuer)
    throw new Error(
      'Notarization needs STITCHGRAM_NOTARY_KEY, STITCHGRAM_NOTARY_KEY_ID and STITCHGRAM_NOTARY_ISSUER together.',
    );
  return { keyPath, keyId, issuer };
}
