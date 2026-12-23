import { product } from '@stitchgram/shared/product';
import { AppError } from 'stitchkit/contract';
import { runNativeCommand } from 'stitchkit/process';
import { z } from 'zod';
import installer from '../../../../scripts/install.sh' with { type: 'text' };
import { environment } from '../env';

export interface UpdateResult {
  action: 'current' | 'available' | 'updated';
  version: string;
  latest: string;
}
export interface UpdateSource {
  version: string;
  /** The version of the newest release. Only the installer decides whether that release is genuine. */
  latest(): Promise<string>;
  /** Installs the newest release and returns its version. */
  install(): Promise<string>;
}

/** Looks for a newer release and installs it unless `check` is set. */
export async function update(
  { version, latest, install }: UpdateSource,
  check: boolean,
): Promise<UpdateResult> {
  const newest = await latest();
  if (Bun.semver.order(newest, version) <= 0)
    return { action: 'current', version, latest: newest };
  if (check) return { action: 'available', version, latest: newest };
  const installed = await install();
  return { action: 'updated', version: installed, latest: newest };
}

const releaseAddress = () =>
  environment.STITCHGRAM_RELEASE ??
  `https://github.com/${product.repository}/releases/latest/download`;
const manifest = z.object({
  schema: z.literal('stitch-release/1'),
  tool: z.literal(product.id),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
});

export async function latestVersion(address = releaseAddress()): Promise<string> {
  try {
    const response = await fetch(`${address}/manifest.json`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return manifest.parse(await response.json()).version;
  } catch (error) {
    throw new AppError('RELEASE_NOT_AVAILABLE', {
      message: 'The newest release cannot be read.',
      status: 503,
      retryable: true,
      cause: error,
      hint: 'Check the connection and try again.',
    });
  }
}

const report = z.object({ toVersion: z.string() });

/**
 * Runs the installer that this program carries. It checks the signature with its own key, replaces the program,
 * restarts the service and updates the app. Its output ends here, so the app can quit in the middle.
 */
export async function installLatest(script = installer): Promise<string> {
  const { exitCode, stdout, stderr } = await runNativeCommand({
    executable: '/bin/sh',
    args: ['-s', '--', '--json'],
    stdin: new TextEncoder().encode(script),
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 15 * 60_000,
    capture: true,
    maxOutputBytes: 1024 * 1024,
  });
  const lines = (bytes: Uint8Array) =>
    new TextDecoder()
      .decode(bytes)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  if (exitCode !== 0)
    throw new AppError('UPDATE_FAILED', {
      message: lines(stderr).at(-1) ?? `The installer ended with the code ${exitCode}.`,
      status: 409,
    });
  return report.parse(JSON.parse(lines(stdout).at(-1) ?? '')).toVersion;
}
