import { homedir } from 'node:os';
import { join } from 'node:path';
import { refuseBuildPath } from 'stitchdevkit/release/installable';
import { repositoryRoot } from '../src/core/paths';
import {
  buildApp,
  builtDevApp,
  compileWithApp,
  keepInstalledAppLive,
  packApp,
  runProgram,
  testSources,
} from '../src/macos/app/build';
import { APP } from '../src/macos/app/identity';
import { installApp } from '../src/macos/app/install';
import { withFixture } from './stand';

const [command, value] = process.argv.slice(2);

switch (command) {
  case 'check': {
    const program = await compileWithApp('Tests', testSources());
    await withFixture({ accounts: true, pace: 20, asksOwner: true }, (env) =>
      runProgram(program, [], env),
    );
    break;
  }
  case 'dev': {
    if (value && value !== '--sign-in') throw new Error('Usage: app dev [--sign-in]');
    await buildApp({ dev: true });
    await withFixture(
      { live: true, anyApp: true, signedOut: value !== undefined },
      async (env) => {
        console.log(
          'StitchGram Dev shows invented data. Choose Quit Completely to stop it.',
        );
        // macOS gives a menu bar item only to an app that LaunchServices starts.
        const passed = Object.entries(env).flatMap(([name, text]) => [
          '--env',
          `${name}=${text}`,
        ]);
        const app = Bun.spawn(['/usr/bin/open', '-n', '-W', ...passed, builtDevApp], {
          stdout: 'inherit',
          stderr: 'inherit',
        });
        process.once('SIGINT', () => {
          Bun.spawnSync([
            '/usr/bin/pkill',
            '-f',
            join(builtDevApp, 'Contents', 'MacOS', APP.executable),
          ]);
        });
        await app.exited;
      },
    );
    break;
  }
  case 'build': {
    if (value && value !== '--release') throw new Error('Usage: app build [--release]');
    const app = await buildApp({ release: value !== undefined });
    await refuseBuildPath({ path: app.appPath, folders: [homedir(), repositoryRoot] });
    console.log(
      JSON.stringify(
        { ...app, archive: await packApp(app.appPath, APP.archive) },
        null,
        2,
      ),
    );
    break;
  }
  case 'install': {
    const { teamIdentifier: team, appPath } = await buildApp();
    console.log(JSON.stringify(await installApp(appPath, { team }), null, 2));
    break;
  }
  case 'live':
    if (value && value !== '--once') throw new Error('Usage: app live [--once]');
    await keepInstalledAppLive({ once: value !== undefined });
    break;
  default:
    console.error(
      'Usage: app <check|dev [--sign-in]|live [--once]|build [--release]|install>',
    );
    process.exit(2);
}
