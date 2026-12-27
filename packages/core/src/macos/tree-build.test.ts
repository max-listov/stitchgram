import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repositoryRoot } from '../core/paths';
import { originOf, refuseTreeBuild, TREE_KEY } from './tree-build';

const picture = (name: string) => ({
  kind: 'png' as const,
  bytes: new Uint8Array(readFileSync(join(repositoryRoot, 'docs', 'brand', name))),
  applySquircleFrame: false,
});

test('only a release has the ordinary icon, and nothing is drawn around either', () => {
  expect(originOf({ release: true })).toEqual({
    icon: picture('app-icon.png'),
    infoPlist: {},
  });
  expect(originOf({})).toEqual({
    icon: picture('app-icon-dev.png'),
    infoPlist: { [TREE_KEY]: true },
  });
  expect(picture('app-icon.png')).not.toEqual(picture('app-icon-dev.png'));
});

test('a release refuses an app that a working tree built', async () => {
  const work = mkdtempSync(join(tmpdir(), 'stitchgram-tree-build-'));
  try {
    mkdirSync(join(work, 'Contents'));
    const write = (keys: object) =>
      writeFileSync(
        join(work, 'Contents', 'Info.plist'),
        `<plist><dict>${Object.keys(keys).map((key) => `<key>${key}</key><true/>`)}</dict></plist>`,
      );
    write(originOf({ release: true }).infoPlist);
    await refuseTreeBuild(work);
    write(originOf({}).infoPlist);
    await expect(refuseTreeBuild(work)).rejects.toThrow('built from a working tree');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
