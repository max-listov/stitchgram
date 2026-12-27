import { join } from 'node:path';
import { releaseLicenses } from 'stitchdevkit/release/installable';
import { repositoryRoot } from '../src/core/paths';

const text = (...path: string[]) => Bun.file(join(...path)).text();
const packed = (name: string) => Bun.resolveSync(`${name}/package.json`, import.meta.dir);

/** The licenses of everything inside the programs of a release: the files that the builds used, the icons and Bun. */
export async function licenses(inputs: readonly string[]): Promise<string> {
  const texts = join(import.meta.dir, 'licenses');
  // This package has its license only in its description.
  const murmur = inputs.find((file) => file.includes('/node_modules/imurmurhash/'));
  if (!murmur) throw new Error('The program has no imurmurhash any more');
  return releaseLicenses({
    product: { title: 'StitchGram (MIT)', text: await text(repositoryRoot, 'LICENSE') },
    root: repositoryRoot,
    inputs: [...inputs, packed('@lobehub/icons-static-svg')],
    texts: {
      '@lobehub/icons-static-svg': await text(texts, 'lobe-icons.txt'),
      imurmurhash:
        (await text(murmur, '..', 'README.md')).split(/^License.*\n-+\n/m)[1] ?? '',
    },
    bun: { version: Bun.version, text: await text(texts, `bun-${Bun.version}.md`) },
  });
}
