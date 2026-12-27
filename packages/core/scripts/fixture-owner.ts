import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { implement } from 'stitchkit/server';
import { createMacosOwnerAsks } from 'stitchkit/service-host/macos';
import { createTestMac } from 'stitchkit/testing/macos';
import { ownerAsksContract } from '../src/access/owner-asks';
import { APP } from '../src/macos/app/identity';
import { place } from '../src/macos/app/install';
import { openProgramSocket } from '../src/programs/socket';

/**
 * Asks the checks of the app on a socket of their own, one question after another. Each question names the answer to
 * the one before it, so the checks see what the service heard. The third is taken back while the person reads it.
 */
export async function askTheChecks(path: string) {
  const mac = createTestMac();
  const bundlePath = join(dirname(path), `${APP.name}.app`);
  const programs = join(bundlePath, 'Contents', 'MacOS');
  mkdirSync(programs, { recursive: true });
  // macOS tells the real path of a program, and the temporary folder is reached through a link.
  const executable = join(realpathSync(programs), APP.executable);
  const pid = 4242;
  mac.processes.set(pid, {
    command: executable,
    signature: { identifier: APP.bundleId, team: mac.team, runtime: true },
  });
  // The checks are another program than the installed app. Which one may answer is a matter of the tests of the service.
  const peer = { pid, uid: 501, pidVersion: null, executable, name: APP.executable };
  const owner = createMacosOwnerAsks({
    app: { ...place(bundlePath), runner: mac.runner },
    teamIdentifier: mac.team,
  });
  let begin: ReturnType<typeof setTimeout> | undefined;
  const socket = await openProgramSocket(path, [
    implement(ownerAsksContract, {
      async asks() {
        const feed = await owner.asks(peer);
        // A question without a listener would start the app.
        begin ??= setTimeout(() => void askAll(), 100);
        return feed;
      },
      answer: ({ input }) => owner.answer(peer, input),
    }),
  ]);
  async function askAll() {
    const first = await owner.ask({ reason: 'answer the first question' });
    const second = await owner.ask({ reason: `go on after ${first}` });
    const third = await owner.ask(
      { reason: `leave after ${second}` },
      { signal: AbortSignal.timeout(400) },
    );
    await owner.ask({ reason: `finish after ${third}` });
  }
  return async () => {
    clearTimeout(begin);
    owner.close();
    await socket.close();
  };
}
