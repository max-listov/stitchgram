import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { readEnvFile } from 'stitchkit/env/file';
import { z } from 'zod';
import {
  commandPrefix,
  repositoryRoot,
  runtimePath,
  standalone,
  stateRoot,
} from '../core/paths';
import { environment } from '../env';

/** The server of a checkout. A standalone program is the server itself. */
export const serverEntry = 'src/server/index.ts';

/** What launchd or systemd starts. */
export interface ServiceProgram {
  command: [executable: string, ...args: string[]];
  workingDirectory: string;
  environment: Record<string, string>;
}

export function serviceProgram(): ServiceProgram {
  if (!standalone)
    return {
      command: [resolveBunExecutable(), serverEntry],
      workingDirectory: join(repositoryRoot, 'packages', 'core'),
      environment: {},
    };
  // An update replaces the file at the same path. The checksum changes the definition, so the new version starts.
  const build = createHash('sha256')
    .update(readFileSync(process.execPath))
    .digest('hex')
    .slice(0, 16);
  return {
    command: [process.execPath, 'serve'],
    workingDirectory: stateRoot,
    environment: { STITCHGRAM_BUILD: build },
  };
}

/** What a person or the app starts to run a command of this installation. */
export const programPath = () =>
  standalone
    ? process.execPath
    : join(repositoryRoot, 'packages', 'core', 'src', 'cli', 'index.ts');

/** One service owns the account. Another installation keeps its own configuration, so this one must not replace it. */
export const anotherInstallation = (message: string, cause?: unknown) =>
  new AppError('SERVICE_FROM_ANOTHER_INSTALLATION', {
    message,
    status: 409,
    cause,
    hint: 'Use that installation. To replace it, remove its service first and run this command again.',
  });

/** One line for a person whose service did not become ready. */
export const readTheLog = (log: string) =>
  `The service started but is not ready. Its log has the reason: ${log}. Then run: ${commandPrefix} setup`;

const portSchema = z.coerce.number().int().min(1).max(65535).default(3033);
/** The configured port. Account credentials are not needed to manage the service. */
export function servicePort(): number {
  const path = runtimePath('.env');
  const file = existsSync(path) ? readEnvFile(path).values.API_PORT : undefined;
  return portSchema.parse(environment.API_PORT ?? file);
}

export function buildServicePathEnv(
  bunPath: string,
  workingDirectory: string,
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const entries = [
    dirname(bunPath),
    join(workingDirectory, 'node_modules', '.bin'),
    join(homeDir, '.local', 'bin'),
    ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin'] : []),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  return [...new Set(entries)].join(':');
}

function resolveBunExecutable(): string {
  const candidate = Bun.which('bun') ?? join(homedir(), '.bun', 'bin', 'bun');
  if (!candidate.startsWith('/') || !existsSync(candidate))
    throw new Error(`Unable to resolve absolute bun executable path (got ${candidate})`);
  return candidate;
}

const localProfile = z.object({ token: z.string().optional() });
const health = z.object({ application: z.object({ ready: z.boolean() }) });

export function localToken(): string | null {
  const path = join(homedir(), '.config', 'stitchgram', 'profiles', 'local.json');
  if (!existsSync(path)) return null;
  return localProfile.parse(JSON.parse(readFileSync(path, 'utf8'))).token ?? null;
}

const answer = z.union([
  z.object({ ok: z.literal(true), version: z.string() }),
  z.object({ error: z.object({ code: z.literal('UNAUTHORIZED') }) }),
]);

/** Whether a StitchGram service answers on this port. It tells its version only to a caller with its key. */
export async function answeringService(
  port: number,
): Promise<{ running: boolean; version: string | null }> {
  const token = localToken();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(3_000),
    });
    const { data } = answer.safeParse(await response.json());
    return {
      running: data !== undefined,
      version: data && 'version' in data ? data.version : null,
    };
  } catch {
    // No listener, or a program that is not StitchGram.
    return { running: false, version: null };
  }
}

const overview = z.object({
  accounts: z.array(
    z.object({ account: z.string(), profile: z.object({ id: z.string() }).nullable() }),
  ),
});

/** The Telegram user of each account that the running service has connected. Empty when none answers. */
export async function connectedUsers(port: number): Promise<Map<string, string>> {
  const token = localToken();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/activity/overview`, {
      method: 'POST',
      body: '{}',
      signal: AbortSignal.timeout(5_000),
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    const { data } = overview.safeParse(await response.json());
    return new Map(
      data?.accounts.flatMap(({ account, profile }) =>
        profile ? [[profile.id, account] as const] : [],
      ),
    );
  } catch {
    // Without the service nobody knows the users. The start then refuses the second account of one user.
    return new Map();
  }
}

/**
 * Resolves once the listener answers and the application reports readiness. A busy
 * computer can take half a minute to load the process and warm the peer cache.
 */
export async function waitForHttpReady(
  port: number,
  signal = AbortSignal.timeout(90_000),
): Promise<void> {
  let last = 'no answer';
  while (!signal.aborted) {
    // The service writes the profile during its first start.
    const token = localToken();
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(3_000),
      });
      last = `HTTP ${response.status}`;
      if (!token && response.status === 401) return;
      if (response.ok && health.parse(await response.json()).application.ready) return;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(250);
  }
  throw new Error(`Timed out waiting for StitchGram on 127.0.0.1:${port} (${last})`);
}
