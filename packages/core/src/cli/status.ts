import { MAIN_ACCOUNT } from '@stitchgram/shared';
import { defineCliCommand } from 'stitchkit/cli';
import { AppError } from 'stitchkit/contract';
import {
  type ProductBriefStatus,
  ProductBriefStatusSchema,
  type ProductServer,
} from 'stitchkit/products';
import { z } from 'zod';
import { ownBuild } from '../core/build';
import { commandPrefix, stateRoot } from '../core/paths';
import { accountSessions, type Sessions } from '../core/session';
import { stitchGramVersion } from '../core/version';
import type { ServiceManager } from '../host/managed';
import { findServiceManager } from '../host/manager';
import { answeringService, servicePort } from '../host/service';
import { mainIsSignedIn } from '../operator/setup';
import { knownServers, profileStore } from './profile';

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
  /** The services that this computer has a profile for. */
  servers(): ProductServer[];
}

/** What cannot be read, in the words for a person. An error can name a path or a value, so it stays out. */
const unread = {
  service: 'The state of the background service cannot be read.',
  signIn: 'The saved sign-in cannot be read.',
  servers: 'The profiles of this computer cannot be read.',
};

/** The state of this installation. It needs no sign-in, no profile and no running service, and it always answers. */
export async function readStatus({
  root,
  sessions,
  manager,
  answering,
  servers,
}: StatusSource): Promise<z.output<typeof status>> {
  const problems = new Set<string>();
  async function known<T>(
    what: keyof typeof unread,
    read: () => T | Promise<T>,
    otherwise: T,
  ): Promise<T> {
    try {
      return await read();
    } catch {
      problems.add(unread[what]);
      return otherwise;
    }
  }
  const answered = await known('service', answering, { running: false, version: null });
  let [ownInstallation, running] = [true, answered.running];
  try {
    if (manager) running = (await manager.status()).running;
  } catch (error) {
    if (AppError.is(error) && error.code === 'FOREIGN_OWNER') ownInstallation = false;
    else problems.add(unread.service);
  }
  // The other installation keeps its session elsewhere. It could not have started without one.
  const configured =
    !ownInstallation ||
    (await known('signIn', () => mainIsSignedIn(root, sessions), running));
  const found = await known('servers', servers, []);
  return {
    tool: 'stitchgram',
    version: stitchGramVersion,
    daemonVersion: answered.version,
    configured,
    daemonState: configured ? (running ? 'running' : 'stopped') : 'unconfigured',
    update: null,
    ownInstallation,
    build: ownBuild,
    servers: found,
    mcp: found.flatMap(({ name, url }) =>
      url ? [{ name: 'stitchgram', server: name, at: { url: `${url}/mcp` } }] : [],
    ),
    ...(problems.size > 0 && { problem: [...problems].join(' ') }),
  };
}

const words: Record<ProductBriefStatus['daemonState'], string> = {
  running: 'The service is running.',
  stopped: `The service is stopped. Start it with: ${commandPrefix} service start`,
  unconfigured: `The ${MAIN_ACCOUNT} account is not signed in. Continue with: ${commandPrefix} setup`,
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
      : result.daemonState === 'running'
        ? 'The service of another StitchGram installation is running.'
        : 'This computer has the service of another StitchGram installation. It does not answer on the port of this one.';
    const lines = [`StitchGram ${result.version}`, service, result.problem];
    return `${lines.filter(Boolean).join('\n')}\n`;
  },
  handler: () =>
    readStatus({
      root: stateRoot,
      sessions: accountSessions(stateRoot),
      manager: findServiceManager(),
      answering: async () => answeringService(servicePort()),
      servers: () => knownServers(profileStore()),
    }),
});
