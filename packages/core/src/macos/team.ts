import { AppError } from 'stitchkit/contract';
import { runNativeCommand } from 'stitchkit/process';
import { parseCodesignDetails } from 'stitchkit/service-host/macos';
import { standalone } from '../core/paths';
import { verifyStitchGramBundleSignature } from './bundle';

/** Reads the Team ID in a signature. An ad-hoc signature has none. */
export interface TeamSources {
  program: () => Promise<string | null>;
  launcher: () => Promise<string | null>;
}
const signatures: TeamSources = {
  // The running process and not its file: an update replaces the file while the old program still runs.
  program: async () => {
    const { stderr } = await runNativeCommand({
      executable: '/usr/bin/codesign',
      args: ['-dvvv', String(process.pid)],
      envPolicy: 'ambient',
      ownerLoss: 'terminate',
      timeoutMs: 5_000,
      capture: true,
      maxOutputBytes: 64 * 1024,
    });
    return parseCodesignDetails(new TextDecoder().decode(stderr)).teamIdentifier;
  },
  launcher: async () => (await verifyStitchGramBundleSignature()).teamIdentifier,
};
const UNSIGNED = {
  program:
    'This StitchGram program has no Developer ID signature, so it cannot check the app. Install a signed release.',
  launcher:
    'This service has no signed launcher, so it cannot check the app. Run “bun run service:install” in the checkout.',
};
const TEAM = /^[A-Z0-9]{10}$/;

/**
 * The developer who signed this service. A standalone program signs for itself. A checkout runs Bun,
 * which has the signature of Bun's author, so there the launcher of the service signs for it.
 */
export async function expectedTeam(
  isStandalone: boolean,
  sources: TeamSources,
): Promise<string> {
  const source = isStandalone ? 'program' : 'launcher';
  const refuse = (cause?: unknown) =>
    new AppError('OWNER_APP_REQUIRED', { message: UNSIGNED[source], status: 403, cause });
  const team = await sources[source]().catch((error) => {
    throw refuse(error);
  });
  if (team === null || !TEAM.test(team)) throw refuse();
  return team;
}

/** Keeps the first good answer. A failure is not kept, so a repaired installation works without a restart. */
export function onceKnown<Value>(read: () => Promise<Value>): () => Promise<Value> {
  let known: Promise<Value> | undefined;
  return () => {
    known ??= read().catch((error) => {
      known = undefined;
      throw error;
    });
    return known;
  };
}
export const ownTeam = onceKnown(() => expectedTeam(standalone, signatures));
