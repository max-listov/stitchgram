import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  inspectRegistryPackage,
  type NpmRegistryFetch,
  type TrustedNpmPackageSubject,
} from 'stitchdevkit/release/npm';
import { z } from 'zod';

/** The SDK has its own version, so its file name does not follow the version of the program. */
export const isSdk = (name: string) => /^stitchgram-sdk-\d+\.\d+\.\d+\.tgz$/.test(name);

/** What npm would take from the archive itself. A private package never leaves this computer. */
const manifest = z.object({
  name: z.literal('@stitchgram/sdk'),
  version: z.string(),
  private: z.undefined().optional(),
  publishConfig: z.strictObject({ access: z.literal('public') }),
});

/** The one SDK archive of a release folder, as npm needs to know it. */
export async function sdkSubject(folder: string): Promise<TrustedNpmPackageSubject> {
  const [file, ...others] = readdirSync(folder).filter(isSdk);
  if (!file || others.length > 0)
    throw new Error(`${folder} must have exactly one SDK archive.`);
  const archivePath = join(folder, file);
  const bytes = await Bun.file(archivePath).bytes();
  const packed = (await new Bun.Archive(bytes).files()).get('package/package.json');
  if (!packed) throw new Error(`${file} has no package.json.`);
  const { name, version } = manifest.parse(JSON.parse(await packed.text()));
  if (file !== `stitchgram-sdk-${version}.tgz`)
    throw new Error(`${file} contains the version ${version}.`);
  return {
    name,
    version,
    archivePath,
    bytes: bytes.byteLength,
    sha256: Bun.SHA256.hash(bytes, 'hex'),
  };
}

/** Only an SDK that npm already has with the same contents may come from a build with an unpublished StitchKit. */
export function requirePublishedPeers(state: 'new' | 'published', withPreview: boolean) {
  if (state === 'new' && withPreview)
    throw new Error(
      'This SDK is new, and the build uses an archive of StitchKit. Publish StitchKit first, then run `devkit preview retire stitchkit`.',
    );
}

/** A published version never changes, so a changed SDK needs a new version. This has to fail before the release and not after it. */
export async function requireFreeOrSame(
  subject: TrustedNpmPackageSubject,
  fetch?: NpmRegistryFetch,
): Promise<'new' | 'published'> {
  const { status, detail } = await inspectRegistryPackage({
    subject,
    ...(fetch ? { fetch } : {}),
  });
  if (status === 'missing') return 'new';
  if (status === 'verified') return 'published';
  throw new Error(
    `npm has another ${subject.name} ${subject.version}. Raise sdk.version in packages/shared/package.json. ${detail}`,
  );
}
