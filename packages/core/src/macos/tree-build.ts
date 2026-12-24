import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MacosIconSource } from 'stitchkit/service-host/macos';
import { repositoryRoot } from '../core/paths';

/** Says in Info.plist that no release built this app. */
export const TREE_KEY = 'StitchGramTreeBuild';

/** The finished picture: it already has Apple's plate and margins, so nothing is drawn around it. */
const icon = (name: string): MacosIconSource => ({
  kind: 'png',
  bytes: new Uint8Array(readFileSync(join(repositoryRoot, 'docs', 'brand', name))),
  applySquircleFrame: false,
});

/**
 * How an app shows where it comes from. Every build has the DEV icon, and only a release has the ordinary one,
 * so a forgotten option gives a DEV too many and never a missing one.
 */
export function originOf(options: { release?: boolean }): {
  icon: MacosIconSource;
  infoPlist: Record<string, true>;
} {
  return options.release
    ? { icon: icon('app-icon.png'), infoPlist: {} }
    : { icon: icon('app-icon-dev.png'), infoPlist: { [TREE_KEY]: true } };
}

/** A release must not carry an app with the DEV icon. */
export async function refuseTreeBuild(appPath: string): Promise<void> {
  if ((await Bun.file(join(appPath, 'Contents', 'Info.plist')).text()).includes(TREE_KEY))
    throw new Error(`${appPath} was built from a working tree and not for a release.`);
}
