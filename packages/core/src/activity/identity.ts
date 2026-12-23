import { basename } from 'node:path';
import type { ActivityEntry } from '@stitchgram/shared';

type Identity = Pick<
  ActivityEntry,
  'principal' | 'grant' | 'key' | 'client' | 'process' | 'mcpClient' | 'address'
>;

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export function isLoopback(address: string | null | undefined): boolean {
  return !!address && loopback.has(address);
}

const opaque = /^(ses_\w+|[0-9a-f-]{32,})$/i;

/** A verified grant or key names its holder. Every other name is a declaration or an observation. */
export function callerOf({
  grant,
  key,
  client,
  process,
  mcpClient,
  principal,
}: Identity): string {
  if (grant) return grant.subject;
  if (key) return key.name;
  if (client) {
    // An address reads as a name. A bare runtime ID stays in the details.
    if (client.session && !opaque.test(client.session)) return client.session;
    return client.harness ?? (client.via === 'cli' ? client.user : null) ?? client.app;
  }
  if (process)
    return process.cwd
      ? `${basename(process.cwd) || '/'} (${process.command})`
      : process.command;
  if (mcpClient) return mcpClient;
  return principal === 'none' ? 'Unauthorized caller' : 'Unidentified caller';
}

export function originOf({ client, process, address }: Identity): string | null {
  const remote = address && !isLoopback(address) ? address : null;
  const parts = client
    ? [client.host ?? remote, client.cwd]
    : [remote, process?.cwd ?? null];
  return parts.filter((part) => part !== null).join(':') || null;
}
