import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { programFolders } from 'stitchkit/program';
import { notUsable } from './errors';

/** Bun keeps the modules of a standalone program in a virtual folder. No checkout is around them. */
export const standalone = import.meta.dir.startsWith('/$bunfs/');

/** The checkout. A standalone program has none. */
export const repositoryRoot = resolve(import.meta.dir, '../../../..');

/** On a Mac a checkout installs the same program as a release, so both have one configuration and one sign-in. */
const installs = standalone || process.platform === 'darwin';

/** The folders of StitchGram, in the home of this process unless another one is named. */
export const foldersOf = (home?: string) =>
  programFolders({ name: 'stitchgram', kind: 'user', root: home });
export const profilesFolder = (home?: string) => join(foldersOf(home).config, 'profiles');
export const localProfileFile = (home?: string) =>
  join(profilesFolder(home), 'local.json');

/** The account configuration, sessions and policies: in the user's folder, or in the checkout that runs the service. */
export const stateRoot = installs ? foldersOf().config : repositoryRoot;

/** Where the installer of a release and a checkout on a Mac put the program. */
export const installedProgram = join(homedir(), '.local', 'bin', 'stitchgram');

/** What the installer keeps beside the databases: the previous version and itself. */
export const installerFolder = join(foldersOf().data, 'program');

/** A service on Linux can have a system user of its own, so programs of other users cannot read the sign-in. */
export const SEPARATE_USER = 'stitchgram';
// program-folder: the home of a system user, whose own configuration and databases are inside it
export const SEPARATE_HOME = '/var/lib/stitchgram';
export const SEPARATE_COMMAND = '/usr/local/bin/stitchgram-owner';
const separated = process.platform === 'linux' && homedir() === SEPARATE_HOME;

/** How a person starts a command of this installation, for example `stitchgram login`. */
export const commandPrefix = installs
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
  const closed = [stateRoot, ...(standalone ? [] : [repositoryRoot])];
  if (
    closed.some(
      (root) =>
        inside(normalized, root) ||
        (existsSync(root) && inside(realpathSync(ancestor), realpathSync(root))),
    )
  ) {
    throw notUsable('PATH_NOT_ALLOWED');
  }
  return normalized;
}
