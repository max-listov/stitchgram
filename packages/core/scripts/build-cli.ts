import { join } from 'node:path';
import { repositoryRoot } from '../src/core/paths';
import { buildApp, buildServiceApp, packApp } from '../src/macos/app/build';
import { APP } from '../src/macos/app/identity';
import { STITCHGRAM_APP } from '../src/macos/bundle';
import { compileCli } from './compile-cli';

/** `--with-app` puts the signed macOS apps inside the CLI. The CLI is complete without them. */
async function signedApps() {
  const { appPath, identity } = await buildApp();
  return [
    await packApp(appPath, APP.archive),
    await packApp(await buildServiceApp(identity), STITCHGRAM_APP.archive),
  ];
}
const outfile = join(repositoryRoot, 'dist', 'stitchgram');
const archives = process.argv.includes('--with-app') ? await signedApps() : [];
await compileCli({ outfile, archives });
console.log(outfile);
