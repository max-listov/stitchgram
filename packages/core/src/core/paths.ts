import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { notUsable } from './errors';

/** Bun keeps the modules of a standalone program in a virtual folder. No checkout is around them. */
export const standalone = import.meta.dir.startsWith('/$bunfs/');

/** The checkout. A standalone program has none. */
export const repositoryRoot = resolve(import.meta.dir, '../../../..');

/** The account configuration, sessions and policies: in the user's folder, or in the checkout that runs the service. */
export const stateRoot = standalone
  ? join(homedir(), '.config', 'stitchgram')
  : repositoryRoot;

/** A service on Linux can have a system user of its own, so programs of other users cannot read the sign-in. */
export const SEPARATE_USER = 'stitchgram';
export const SEPARATE_HOME = '/var/lib/stitchgram';
export const SEPARATE_COMMAND = '/usr/local/bin/stitchgram-owner';
const separated = process.platform === 'linux' && homedir() === SEPARATE_HOME;

/** How a person starts a command of this installation, for example `stitchgram login`. */
export const commandPrefix = standalone
  ? separated
    ? 'stitchgram-owner'
    : 'stitchgram'
  : 'bun run cli';

export function runtimePath(path: string): string {
  return resolve(stateRoot, path);
}

function inside(path: string, root: string): boolean {
  const rest = relative(root, path);
  return (
    rest === '' || (rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
  );
}

export function externalPath(path: string): string {
  if (!isAbsolute(path)) throw notUsable('PATH_NOT_ABSOLUTE');
  const normalized = resolve(path);
  let ancestor = normalized;
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor)
    ancestor = dirname(ancestor);
  if (
    inside(normalized, stateRoot) ||
    inside(realpathSync(ancestor), realpathSync(stateRoot))
  ) {
    throw notUsable('PATH_NOT_ALLOWED');
  }
  return normalized;
}
