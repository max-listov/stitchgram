import { existsSync } from 'node:fs';
import { AppError } from 'stitchkit/contract';
import {
  type InstallMacosAppOptions,
  installMacosApp,
  installMacosProgram,
  readMacosSignature,
} from 'stitchkit/service-host/macos';
import { embeddedFile } from '../core/embedded';
import { standalone } from '../core/paths';
import { PROGRAM_ID, STITCHGRAM_APP, verifyStitchGramBundleSignature } from './bundle';
import { ownTeam } from './team';

type Placed = Promise<{ readonly state: string }>;

/** The app that gives the service its name, its icon and its rights in macOS, and the program that it starts. */
export interface ServiceParts {
  /** The Team ID of both signatures. It tells an earlier place of the service from a stranger. */
  team(): Promise<string>;
  app(bundlePath: string): Placed;
  /** Puts the program in its place. Without it the installer of a release has done that before. */
  program?(path: string): Placed;
}

const installServiceApp = (
  source: InstallMacosAppOptions['source'],
  bundlePath: string,
  team: string,
) =>
  installMacosApp({
    source,
    bundlePath,
    bundleIdentifier: STITCHGRAM_APP.bundleId,
    teamIdentifier: team,
    // launchd would start it again.
    running: 'leave',
  });

/** A release carries the signed app. A program that somebody built without it is the service itself. */
function releasedParts(): ServiceParts | null {
  if (!embeddedFile(STITCHGRAM_APP.archive)) return null;
  const source = { embedded: STITCHGRAM_APP.archive };
  return {
    team: ownTeam,
    app: async (bundlePath) => installServiceApp(source, bundlePath, await ownTeam()),
  };
}

/** Commands from the sources look after the installed service. Only `service:install` has a build to install. */
const sourceParts: ServiceParts = {
  team: async () => (await verifyStitchGramBundleSignature()).teamIdentifier,
  app: () =>
    Promise.reject(
      new AppError('CHECKOUT', {
        message: 'This is a checkout, and only an installed program can be the service.',
        status: 400,
        hint: 'Run: bun run service:install',
      }),
    ),
};
export const ownParts = () => (standalone ? releasedParts() : sourceParts);

/** The parts that a checkout has just built. */
export const builtParts = (built: {
  program: string;
  app: string;
  team: string;
}): Required<ServiceParts> => ({
  team: async () => built.team,
  app: (bundlePath) => installServiceApp(built.app, bundlePath, built.team),
  async program(path) {
    await refuseStranger(path);
    return installMacosProgram({
      source: built.program,
      path,
      identifier: PROGRAM_ID,
      teamIdentifier: built.team,
    });
  },
});

/** Another program can have the same name. It is not replaced. */
async function refuseStranger(path: string): Promise<void> {
  if (!existsSync(path)) return;
  if ((await readMacosSignature(path)).identifier === PROGRAM_ID) return;
  throw new AppError('COMMAND_TAKEN', {
    message: `${path} is not a signed StitchGram program, so it is not replaced.`,
    status: 409,
    hint: 'Move that file away and run the command again.',
  });
}
