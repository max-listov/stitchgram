import { join } from 'node:path';
import { repositoryRoot } from '../src/core/paths';
import { compileCli } from './compile-cli';
import { buildInstallation } from './mac-installation';

/** `--with-app` builds what `service:install` installs: a signed program with the macOS apps inside. */
const outfile = join(repositoryRoot, 'dist', 'stitchgram');
if (process.argv.includes('--with-app')) await buildInstallation({ outfile });
else await compileCli({ outfile });
console.log(outfile);
