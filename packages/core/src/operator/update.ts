import { product } from '@stitchgram/shared/product';
import { AppError } from 'stitchkit/contract';
import { runTextCommand } from 'stitchkit/process';
import {
  PRODUCT_RELEASE_FILES,
  ProductInstallReportSchema,
  ProductReleaseManifestSchema,
} from 'stitchkit/products';
import { embeddedFile } from '../core/embedded';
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

export async function latestVersion(address = releaseAddress()): Promise<string> {
  try {
    const response = await fetch(`${address}/${PRODUCT_RELEASE_FILES.manifest}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { tool, version } = ProductReleaseManifestSchema.parse(await response.json());
    if (tool !== product.id) throw new Error(`This is a release of ${tool}`);
    return version;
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

/** The program of a release carries its installer. */
async function ownInstaller(): Promise<string> {
  const script = embeddedFile(PRODUCT_RELEASE_FILES.installer);
  if (!script) throw new Error('This program was built without its installer');
  return script.text();
}

const lastLine = (text: string) => text.trim().split('\n').at(-1)?.trim() ?? '';

/**
 * Runs the installer that this program carries. It checks the signature with its own key, replaces the program and
 * lets the new one `settle` the service and the app. Its output ends here, so the app can quit in the middle.
 */
export async function installLatest(script?: string): Promise<string> {
  const { exitCode, stdout, stderr } = await runTextCommand({
    executable: '/bin/sh',
    args: ['-s', '--', '--json'],
    stdin: script ?? (await ownInstaller()),
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 15 * 60_000,
    exitCodes: 'any',
  });
  if (exitCode !== 0)
    throw new AppError('UPDATE_FAILED', {
      message: lastLine(stderr) || `The installer ended with the code ${exitCode}.`,
      status: 409,
    });
  return ProductInstallReportSchema.parse(JSON.parse(lastLine(stdout))).toVersion;
}
