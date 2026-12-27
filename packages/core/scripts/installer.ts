import { join } from 'node:path';
import { product } from '@stitchgram/shared/product';
import type {
  InstallableReleaseDeclaration,
  ProductInstallerDeclaration,
} from 'stitchdevkit/release/installable';
import shared from '../../shared/package.json' with { type: 'json' };
import { repositoryRoot } from '../src/core/paths';
import { stitchGramVersion } from '../src/core/version';

export { product };
export const releaseFolder = join(repositoryRoot, 'dist', 'release');
/** The name starts like a program, so a folder for one computer may leave it out. */
export const LICENSES = 'stitchgram-licenses.txt';

/** What the installer of a release has to know. DevKit writes `install.sh` from it. */
export const installer = {
  product,
  systems: ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'],
  program: 'stitchgram-{system}',
  settle: ['settle'],
  setup: ['setup'],
  // Up to version 0.7.4 the program does not know `settle`. On Linux its `start` leaves a running service alone, also
  // one of a newer version or one that does not answer. On a Mac only `start` gives the service its own program back.
  darwin: { settleEarlier: ['service', 'start'] },
  linux: { settleEarlier: ['service', 'restart'] },
} satisfies ProductInstallerDeclaration;

/** The files of a release beside its programs. */
export const release = {
  version: stitchGramVersion,
  assets: [
    {
      name: `stitchgram-sdk-${shared.sdk.version}.tgz`,
      platform: 'any',
      arch: 'any',
      kind: 'sdk',
    },
    { name: LICENSES, platform: 'any', arch: 'any', kind: 'licenses' },
  ],
} satisfies InstallableReleaseDeclaration;
