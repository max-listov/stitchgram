import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { repositoryRoot } from '../src/core/paths';

const identity = z.object({ name: z.string(), version: z.string(), license: z.string() });
const texts = join(import.meta.dir, 'licenses');
/** Packages without a file of their own for the license. The function says where the text is. */
const elsewhere: Record<string, (folder: string) => string> = {
  imurmurhash: (folder) =>
    readFileSync(join(folder, 'README.md'), 'utf8').split(/^License.*\n-+\n/m)[1] ?? '',
  '@lobehub/icons-static-svg': () => readFileSync(join(texts, 'lobe-icons.txt'), 'utf8'),
};

/** The folder of the installed package that a file belongs to, or null for a file of StitchGram. */
const packageOf = (file: string) =>
  /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? null;

function licenseOf(folder: string): string {
  const { name, version, license } = identity.parse(
    JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')),
  );
  const files = readdirSync(folder)
    .filter((file) => /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i.test(file))
    .sort();
  const text =
    elsewhere[name]?.(folder) ??
    files.map((file) => readFileSync(join(folder, file), 'utf8')).join('\n');
  if (!text.trim())
    throw new Error(
      `${name} ${version} has no license text. Add its source to scripts/licenses.ts.`,
    );
  return `${name} ${version} (${license})\n\n${text.trim()}`;
}

/** The licenses of everything inside the programs of a release: the files that the build really used, the icons and Bun. */
export function releaseLicenses(inputs: readonly string[]): string {
  const icons = dirname(
    Bun.resolveSync('@lobehub/icons-static-svg/package.json', import.meta.dir),
  );
  const folders = new Set([
    ...inputs.flatMap((file) => packageOf(resolve(file)) ?? []),
    icons,
  ]);
  const bun = join(texts, `bun-${Bun.version}.md`);
  return [
    `StitchGram (MIT)\n\n${readFileSync(join(repositoryRoot, 'LICENSE'), 'utf8').trim()}`,
    ...[...folders].map(licenseOf).sort(),
    `Bun ${Bun.version}: https://github.com/oven-sh/bun/tree/bun-v${Bun.version}\n\n${readFileSync(bun, 'utf8').trim()}`,
  ]
    .join(`\n\n${'-'.repeat(80)}\n\n`)
    .concat('\n');
}
