import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { profileStore } from '../src/cli/profile';
import { environment } from '../src/env';

/** Two runs at the same time must not share a service. */
function freePort(): number {
  const probe = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  const { port } = probe;
  probe.stop(true);
  if (!port) throw new Error('No port is free for the fixture service');
  return port;
}

/** Runs a program against the fixture service. Neither the account nor saved profiles are touched. */
export async function withFixture(
  options: {
    live?: boolean;
    anyApp?: boolean;
    accounts?: boolean;
    /** The name of the invented computer. */
    host?: string;
    /** A folder with a photo for each invented chat. Without it the app shows first letters. */
    photos?: string;
    signedOut?: boolean;
    pace?: number;
    /** Asks the program as the owner, on the socket that it gets as FIXTURE_OWNER_SOCKET. */
    asksOwner?: boolean;
  },
  use: (env: Record<string, string>) => Promise<void>,
) {
  const work = mkdtempSync(join(tmpdir(), 'stitchgram-app-fixture-'));
  const token = crypto.randomUUID();
  const port = freePort();
  const socket: Record<string, string> = options.asksOwner
    ? { FIXTURE_OWNER_SOCKET: join(work, 'owner.sock') }
    : {};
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
        ...(options.photos ? { FIXTURE_PHOTOS: options.photos } : {}),
        ...socket,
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
    await use({
      STITCHGRAM_PROFILES: profiles,
      STITCHGRAM_PROGRAM: program,
      ...socket,
      ...(options.host ? { FIXTURE_HOST: options.host } : {}),
    });
  } finally {
    service.kill();
    await service.exited;
    rmSync(work, { recursive: true, force: true });
  }
}
