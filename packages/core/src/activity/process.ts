import type { ActivityEntry } from '@stitchgram/shared';
import { type LoopbackConnection, loopbackPeerOf } from 'stitchkit/server';

/**
 * Names the local process behind a loopback connection. Arguments are not read:
 * they can contain credentials.
 */
export function callerProcess(connection: LoopbackConnection): ActivityEntry['process'] {
  const peer = loopbackPeerOf(connection);
  return peer
    ? { pid: peer.pid, command: peer.name ?? 'unknown', cwd: peer.workingDirectory }
    : null;
}
