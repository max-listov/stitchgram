import { hostname } from 'node:os';

let known: string | undefined;
/** The name the user gave this computer. On macOS the network can replace the host name. */
export function machineName(): string {
  if (known) return known;
  if (process.platform === 'darwin') {
    const result = Bun.spawnSync(['/usr/sbin/scutil', '--get', 'LocalHostName'], {
      stderr: 'ignore',
      timeout: 2_000,
    });
    if (result.success) known = result.stdout.toString().trim();
  }
  known ||= hostname().replace(/\.local$/, '');
  return known;
}
