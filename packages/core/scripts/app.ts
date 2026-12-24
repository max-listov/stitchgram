import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { profileStore } from '../src/cli/profile';
import { environment } from '../src/env';
import {
  buildApp,
  builtDevApp,
  compileHelper,
  packApp,
  runProgram,
} from '../src/macos/app/build';
import { APP } from '../src/macos/app/identity';
import { installApp } from '../src/macos/app/install';
import { refuseBuildPath } from './build-path';

const [command, value, option] = process.argv.slice(2);

/** Runs a program against the fixture service. Neither the account nor saved profiles are touched. */
async function withFixture(
  options: {
    live?: boolean;
    anyApp?: boolean;
    accounts?: boolean;
    host?: string;
    signedOut?: boolean;
    pace?: number;
  },
  use: (env: Record<string, string>) => Promise<void>,
) {
  const work = mkdtempSync(join(tmpdir(), 'stitchgram-app-fixture-'));
  const token = crypto.randomUUID();
  const port = 3990;
  const service = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'fixture-service.ts')],
    {
      env: {
        ...environment,
        FIXTURE_PORT: String(port),
        FIXTURE_TOKEN: token,
        ...(options.accounts ? { FIXTURE_ACCOUNTS: '3' } : {}),
        ...(options.live ? { FIXTURE_LIVE: '1' } : {}),
        ...(options.anyApp ? { FIXTURE_ANY_APP: '1' } : {}),
        ...(options.host ? { FIXTURE_HOST: options.host } : {}),
      },
      stdout: 'ignore',
      stderr: 'inherit',
    },
  );
  try {
    const url = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10_000;
    while (
      !(await fetch(url).then(
        () => true,
        () => false,
      ))
    ) {
      if (Date.now() > deadline || service.exitCode !== null)
        throw new Error('The fixture service did not start');
      await Bun.sleep(100);
    }
    const profiles = join(work, 'profiles');
    if (!options.signedOut)
      profileStore(profiles).write('local', { url, token, timeoutMs: 30_000 });
    // The app starts one program without knowing about Bun or the fixture.
    const program = join(work, 'stitchgram');
    const quoted = (values: string[]) =>
      values.map((text) => `'${text.replaceAll("'", `'\\''`)}'`).join(' ');
    const settings = [
      `STITCHGRAM_PROFILES=${profiles}`,
      `FIXTURE_URL=${url}`,
      `FIXTURE_TOKEN=${token}`,
      `FIXTURE_PACE=${options.pace ?? 1_000}`,
    ];
    writeFileSync(
      program,
      `#!/bin/sh\nexec /usr/bin/env ${quoted([...settings, process.execPath, join(import.meta.dir, 'fixture-program.ts')])} "$@"\n`,
    );
    chmodSync(program, 0o700);
    await use({ STITCHGRAM_PROFILES: profiles, STITCHGRAM_PROGRAM: program });
  } finally {
    service.kill();
    await service.exited;
    rmSync(work, { recursive: true, force: true });
  }
}

switch (command) {
  case 'check': {
    const program = await compileHelper('Tests');
    await withFixture({ accounts: true, pace: 20 }, (env) =>
      runProgram(program, [], env),
    );
    break;
  }
  case 'snapshot': {
    if (!value || value.startsWith('-') || (option && option !== '--screen'))
      throw new Error('Usage: app snapshot <output folder> [--screen]');
    const output = resolve(value);
    mkdirSync(output, { recursive: true });
    const program = await compileHelper('Snapshots');
    const host = 'Studio';
    await withFixture({ anyApp: true, host, accounts: !option }, (env) =>
      runProgram(program, option ? [output, option] : [output], {
        ...env,
        FIXTURE_HOST: host,
      }),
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
    const app = await buildApp();
    refuseBuildPath(app.appPath);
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
    const archive = Bun.file(await packApp(appPath, APP.archive));
    console.log(JSON.stringify(await installApp(archive, { team }), null, 2));
    break;
  }
  default:
    console.error(
      'Usage: app <check|snapshot <folder> [--screen]|dev [--sign-in]|build|install>',
    );
    process.exit(2);
}
