import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { product } from '@stitchgram/shared/product';
import { writeFileAtomic } from 'stitchkit/files';
import { registerProgram, unregisterProgram } from 'stitchkit/products/install';
import { programFolders } from 'stitchkit/program';
import mark from '../../../../docs/brand/stitchgram-mark.webp' with { type: 'file' };
import { foldersOf, installedProgram, standalone } from '../core/paths';

const listTarget = (home?: string) => {
  const { config } = programFolders({ name: 'stitchmux', kind: 'user', root: home });
  return { directory: join(config, 'programs'), id: product.id };
};

const places = (home?: string) => {
  const folders = foldersOf(home);
  return {
    list: listTarget(home),
    socket: folders.socket('owner.sock'),
    icon: join(folders.state, 'icon.webp'),
  };
};
export const programSocket = (home?: string) => places(home).socket;

async function writeIcon(path: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path, await Bun.file(mark).bytes(), { mode: 0o600 });
}

/**
 * StitchMux lists the programs of a computer and shows the steps of an agent in its conversation. This file tells
 * it the command of StitchGram and where the service answers. StitchMux can also be installed later.
 */
export async function listInStitchMux(program: string, home?: string) {
  let target: ReturnType<typeof places>;
  try {
    target = places(home);
  } catch (error) {
    return {
      status: 'failed' as const,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  const { list, socket, icon } = target;
  // StitchMux works without the picture, so the entry does not depend on it.
  const hasIcon = await writeIcon(icon).then(
    () => true,
    () => false,
  );
  return registerProgram(list, {
    name: product.label,
    command: [program],
    socket,
    ...(hasIcon && { icon }),
  });
}

/** Leaves a file that names another program. A folder that is then empty goes too. */
export const unlistFromStitchMux = (program: string, home?: string) =>
  unregisterProgram(listTarget(home), program);

/**
 * For the installer, after an installation and an update. Code from a checkout has no command to name, and neither
 * has a build that nobody installed. A list that cannot be written stops nothing, and the reason is told.
 */
export const listThisProgram = async () =>
  standalone && existsSync(installedProgram)
    ? listInStitchMux(installedProgram)
    : { status: 'not-installed' as const };
export type Listed = Awaited<ReturnType<typeof listThisProgram>>;
