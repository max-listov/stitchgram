import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  installedProgram,
  localProfileFile,
  runtimePath,
  standalone,
} from '../core/paths';
import { effectiveApiPort } from '../core/settings';

/** The program of this installation on a Mac. A checkout has its build where the installer of a release puts it. */
export const programPath = () => (standalone ? process.execPath : installedProgram);

/** The configured port. Account credentials are not needed to manage the service. */
export function servicePort(): number {
  return effectiveApiPort({ envFilePath: runtimePath('.env') });
}

const localProfile = z.object({ token: z.string().optional() });
const health = z.object({ application: z.object({ ready: z.boolean() }) });

export function localToken(): string | null {
  const path = localProfileFile();
  if (!existsSync(path)) return null;
  return localProfile.parse(JSON.parse(readFileSync(path, 'utf8'))).token ?? null;
}

/** A key that cannot be read does not mean that the service is stopped. */
function readableToken(): string | null {
  try {
    return localToken();
  } catch {
    return null;
  }
}

const answer = z.union([
  z.object({ ok: z.literal(true), version: z.string() }),
  z.object({ error: z.object({ code: z.literal('UNAUTHORIZED') }) }),
]);

/** Whether a StitchGram service answers on this port. It tells its version only to a caller with its key. */
export async function answeringService(
  port: number,
): Promise<{ running: boolean; version: string | null }> {
  const token = readableToken();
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

/** Asks once whether the application is ready. Without an answer, or with another one, it says why. */
export async function askService(port: number, signal: AbortSignal): Promise<'current'> {
  // The service writes the profile during its first start.
  const token = localToken();
  const response = await fetch(`http://127.0.0.1:${port}/`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!token && response.status === 401) return 'current';
  if (!response.ok) throw new Error(`it answers with HTTP ${response.status}`);
  if (!health.parse(await response.json()).application.ready)
    throw new Error('it has no connection to Telegram yet');
  return 'current';
}

/** Whether the service becomes ready in this time. */
export async function becomesReady(port: number, timeoutMs: number): Promise<boolean> {
  const late = AbortSignal.timeout(timeoutMs);
  while (!late.aborted) {
    const once = AbortSignal.any([late, AbortSignal.timeout(3_000)]);
    if (
      await askService(port, once).then(
        () => true,
        () => false,
      )
    )
      return true;
    await Bun.sleep(250);
  }
  return false;
}
