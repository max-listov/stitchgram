import { MAIN_ACCOUNT } from '@stitchgram/shared';
import { defineCliCommand } from 'stitchkit/cli';
import { AppError } from 'stitchkit/contract';
import { type ProductBriefStatus, ProductBriefStatusSchema } from 'stitchkit/products';
import { z } from 'zod';
import { stateRoot } from '../core/paths';
import { accountSessions, type Sessions } from '../core/session';
import { stitchGramVersion } from '../core/version';
import { findServiceManager, type ServiceManager } from '../host/manager';
import { answeringService, servicePort } from '../host/service';
import { mainIsSignedIn } from '../operator/setup';

const status = ProductBriefStatusSchema.extend({
  ownInstallation: z
    .boolean()
    .describe(
      'False when the service of this computer runs from another StitchGram installation.',
    ),
});

export interface StatusSource {
  root: string;
  sessions: Sessions;
  manager: Pick<ServiceManager, 'status'> | null;
  /** The service that answers on the port of this installation. */
  answering(): Promise<{ running: boolean; version: string | null }>;
}

/** The state of this installation. It needs no sign-in, no profile and no running service. */
export async function readStatus({
  root,
  sessions,
  manager,
  answering,
}: StatusSource): Promise<z.output<typeof status>> {
  const answered = await answering();
  let [ownInstallation, running] = [true, answered.running];
  try {
    if (manager) running = (await manager.status()).running;
  } catch (error) {
    const code = AppError.is(error) ? error.code : null;
    // With another HOME there is no service of this installation, and `answered` is the whole truth.
    if (code !== 'FOREIGN_HOME') {
      if (code !== 'SERVICE_FROM_ANOTHER_INSTALLATION') throw error;
      ownInstallation = false;
    }
  }
  // The other installation keeps its session elsewhere. It could not have started without one.
  const configured = !ownInstallation || (await mainIsSignedIn(root, sessions));
  return {
    tool: 'stitchgram',
    version: stitchGramVersion,
    daemonVersion: answered.version,
    configured,
    daemonState: configured ? (running ? 'running' : 'stopped') : 'unconfigured',
    update: null,
    ownInstallation,
  };
}

const words: Record<ProductBriefStatus['daemonState'], string> = {
  running: 'The service is running.',
  stopped: 'The service is stopped. Start it with: stitchgram service start',
  unconfigured: `The ${MAIN_ACCOUNT} account is not signed in. Continue with: stitchgram setup`,
  'not-applicable': 'There is no service.',
};

export const statusCommand = defineCliCommand({
  name: 'status',
  description:
    'Show the installed version, the sign-in and the background service. It works before the setup.',
  input: z.strictObject({
    brief: z
      .boolean()
      .default(true)
      .describe(
        'The short status that every Stitch tool has. This tool has no longer one.',
      ),
  }),
  output: status,
  present({ result, options }) {
    if (options.json) return `${JSON.stringify(result)}\n`;
    const service = result.ownInstallation
      ? words[result.daemonState]
      : `The service of another StitchGram installation is ${result.daemonState}.`;
    return `StitchGram ${result.version}\n${service}\n`;
  },
  handler: () =>
    readStatus({
      root: stateRoot,
      sessions: accountSessions(stateRoot),
      manager: findServiceManager(),
      answering: () => answeringService(servicePort()),
    }),
});
