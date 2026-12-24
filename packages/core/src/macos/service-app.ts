import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findDeveloperIds,
  installMacosApp,
  resolveSigningIdentity,
} from 'stitchkit/service-host/macos';
import { ensureStitchGramAppBundle, STITCHGRAM_APP } from './bundle';
import { embeddedFile } from './embedded';
import { ownTeam } from './team';

/** How this installation makes the app that gives the service its name, its icon and its rights in macOS. */
export interface ServiceApp {
  place(
    bundlePath: string,
    options: {
      program: string;
      workingDirectory: string;
      identity?: string;
      force?: boolean;
    },
  ): Promise<{ readonly state: string }>;
  /** The Team ID of its signature. It tells an earlier place of the service from a stranger. */
  team(identity?: string): Promise<string>;
}

/** A checkout signs a launcher around Bun with the certificate of this Mac. */
export const checkoutServiceApp: ServiceApp = {
  place: (bundlePath, { program: bunPath, ...options }) =>
    ensureStitchGramAppBundle({ bundlePath, bunPath, ...options }),
  async team(identity) {
    const chosen = await resolveSigningIdentity(identity ? { identity } : {});
    const found = (await findDeveloperIds()).find(
      ({ sha1, commonName }) => sha1 === chosen || commonName === chosen,
    );
    if (!found?.teamId) throw new Error(`The certificate ${chosen} names no team.`);
    return found.teamId;
  },
};

/** A release carries the signed app. A program that somebody built without it is the service itself. */
export function releasedServiceApp(): ServiceApp | null {
  const archive = embeddedFile(STITCHGRAM_APP.archive);
  if (!archive) return null;
  return {
    team: () => ownTeam(),
    async place(bundlePath) {
      const work = await mkdtemp(join(tmpdir(), 'stitchgram-service-'));
      try {
        const source = join(work, STITCHGRAM_APP.archive);
        await Bun.write(source, archive);
        return await installMacosApp({
          source,
          bundlePath,
          bundleIdentifier: STITCHGRAM_APP.bundleId,
          teamIdentifier: await ownTeam(),
          // launchd would start it again.
          running: 'leave',
        });
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
  };
}
