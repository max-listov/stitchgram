import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { loopbackPeerOf } from 'stitchkit/server';
import { verifyPeerApp } from 'stitchkit/service-host/macos';
import { originFromRequest } from '../activity/journal';
import { APP } from '../macos/app/identity';
import { ownTeam } from '../macos/team';

const refuse = (message: string, cause?: unknown) =>
  new AppError('OWNER_APP_REQUIRED', { message, status: 403, cause });

const installedExecutable = () =>
  join(homedir(), 'Applications', `${APP.name}.app`, 'Contents', 'MacOS', APP.executable);

/**
 * Whether this process runs the file of the installed app. When it does and its signature is not
 * the one of this service, the refusal says why.
 */
export async function runsInstalledApp(
  peer: { pid: number; executable: string | null },
  installed = installedExecutable(),
  team = ownTeam,
): Promise<boolean> {
  if (peer.executable !== installed) return false;
  const teamIdentifier = await team();
  await verifyPeerApp(peer, {
    bundleIdentifier: APP.bundleId,
    teamIdentifier,
    timeoutMs: 5_000,
  }).catch((cause) => {
    throw refuse(
      'The StitchGram app and the service are not signed by the same developer. Install both from the same release or checkout.',
      cause,
    );
  });
  return true;
}

/**
 * Whether the request comes from the installed app on this Mac. The caller cannot claim it:
 * the system says which process holds the other end of the connection, and the signature
 * says what that process is.
 */
export async function fromOwnerApp(request: Request | undefined): Promise<boolean> {
  if (process.platform !== 'darwin' || !request) return false;
  const connection = originFromRequest(request).peer;
  const peer = connection && loopbackPeerOf(connection);
  return !!peer && (await runsInstalledApp(peer));
}

export async function requireOwnerApp(
  request: Request | undefined,
  trusted = fromOwnerApp,
): Promise<void> {
  if (!(await trusted(request)))
    throw refuse("Only the installed StitchGram app on the service's Mac can do this.");
}
