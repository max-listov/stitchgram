/**
 * Writes the manifest and the signed checksums of the files in dist/release. It compiles nothing, so no
 * compiler and no package script runs beside the key. Two keys sign while the key changes.
 * `--complete` refuses a folder without the programs of every system.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { product } from '@stitchgram/shared/product';
import {
  sealInstallableRelease,
  verifyInstallableRelease,
} from 'stitchdevkit/release/installable';
import { stitchGramVersion } from '../src/core/version';
import { environment } from '../src/env';
import { releaseAssets, releaseFolder } from './release-files';

const {
  STITCHGRAM_RELEASE_SIGNING_KEY: current,
  STITCHGRAM_RELEASE_PREVIOUS_KEY: previous,
} = environment;
const file =
  environment.STITCHGRAM_RELEASE_KEY ??
  join(homedir(), '.config', 'stitchgram', 'release-signing.pem');
const privateKeys = [current, previous].flatMap((key) => (key?.trim() ? [key] : []));
if (privateKeys.length === 0 && existsSync(file))
  privateKeys.push(readFileSync(file, 'utf8'));
if (privateKeys.length === 0)
  throw new Error(
    'There is no key: set STITCHGRAM_RELEASE_SIGNING_KEY or STITCHGRAM_RELEASE_KEY.',
  );

const release = {
  version: stitchGramVersion,
  assets: releaseAssets(releaseFolder, process.argv.includes('--complete')),
};
const { signedWith } = await sealInstallableRelease({
  folder: releaseFolder,
  product,
  release,
  privateKeys,
});
await verifyInstallableRelease({ folder: releaseFolder, product });
console.log(
  `${releaseFolder}\nStitchGram ${stitchGramVersion}, signed with ${signedWith.join(' and ')}`,
);
