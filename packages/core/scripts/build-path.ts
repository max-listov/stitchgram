import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { repositoryRoot } from '../src/core/paths';

/** The folders that name the computer of the build. JavaScript keeps its strings in one of these two encodings. */
const buildFolders = [homedir(), repositoryRoot];
const encodings = ['utf8', 'utf16le'] as const;

/** Stops a release that tells where it was built. A folder is searched with everything in it. */
export function refuseBuildPath(
  path: string,
  folders: readonly string[] = buildFolders,
): void {
  const files = statSync(path).isDirectory()
    ? [...new Bun.Glob('**/*').scanSync({ cwd: path, dot: true })].map((name) =>
        join(path, name),
      )
    : [path];
  for (const file of files) {
    const bytes = readFileSync(file);
    if (
      folders.some((folder) =>
        encodings.some((encoding) => bytes.includes(Buffer.from(folder, encoding))),
      )
    )
      throw new Error(
        `${file} contains a path of this computer. The release stops here.`,
      );
  }
}
