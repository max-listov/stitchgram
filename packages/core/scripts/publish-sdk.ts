/**
 * Publishes the SDK of a sealed release to npm: publish-sdk.ts <sealed folder>. It runs only in the release
 * workflow, where npm trusts the workflow itself, so there is no token. A version that npm already has with
 * the same bytes is skipped. The same version with other bytes is refused.
 */

import { resolve } from 'node:path';
import { product } from '@stitchgram/shared/product';
import { verifyInstallableRelease } from 'stitchdevkit/release/installable';
import {
  publishTrustedNpmPackages,
  type TrustedNpmSource,
} from 'stitchdevkit/release/npm';
import { stitchGramVersion } from '../src/core/version';
import { environment } from '../src/env';
import { requireFreeOrSame, sdkSubject } from './sdk-release';

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('Usage: publish-sdk.ts <sealed folder>');
await verifyInstallableRelease({ folder: resolve(folder), product });
const subject = await sdkSubject(resolve(folder));
// The first version is published by hand and has no provenance to wait for.
if ((await requireFreeOrSame(subject)) === 'published') {
  console.log(
    `npm already has ${subject.name} ${subject.version} with the same contents.`,
  );
} else {
  const source: TrustedNpmSource = {
    repository: product.repository,
    tag: `v${stitchGramVersion}`,
    sha: environment.GITHUB_SHA ?? '',
    workflowPath: '.github/workflows/release.yml',
  };
  await publishTrustedNpmPackages({ packages: [subject], source });
  console.log(`Published ${subject.name} ${subject.version}.`);
}
