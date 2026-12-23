import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MAIN_ACCOUNT } from '@stitchgram/shared';
import { AppError } from 'stitchkit/contract';
import { readEnvFile } from 'stitchkit/env/file';
import { writeFileAtomicSync } from 'stitchkit/files';
import { readAccounts, rememberAccount } from '../accounts/config';
import type { Sessions } from '../core/session';
import type { ServiceManager } from '../host/manager';
import type { ApiKeys, Conversation } from './conversation';
import type { SignInOptions, SignInResult } from './sign-in';

const DEFAULT_PORT = 3033;

export interface Installation {
  /** The folder with the configuration. */
  root: string;
  sessions: Sessions;
  person: Conversation;
  /** Null where nothing can keep the service running. */
  manager: ServiceManager | null;
  signIn(options: SignInOptions): Promise<SignInResult>;
  /** Whether the service answers and has its account. */
  ready(port: number, timeoutMs: number): Promise<boolean>;
  /** The Telegram users that the running service has connected, with the name of each account. */
  users(port: number): Promise<ReadonlyMap<string, string>>;
  /** Ends the questions. A service that is already starting is not interrupted. */
  signal: AbortSignal;
}

export const readSettings = (root: string): Partial<Record<string, string>> => {
  const file = join(root, '.env');
  return existsSync(file) ? readEnvFile(file).values : {};
};
export const portOf = (root: string) =>
  Number(readSettings(root).API_PORT || DEFAULT_PORT);

export function savedKeys(root: string): ApiKeys | null {
  const { TG_API_ID, TG_API_HASH } = readSettings(root);
  return TG_API_ID && TG_API_HASH
    ? { apiId: Number(TG_API_ID), apiHash: TG_API_HASH.trim() }
    : null;
}

/** The accounts with a session on this computer. Telegram can still have ended a session. */
export async function signedInAccounts(
  root: string,
  sessions: Sessions,
): Promise<string[]> {
  const names = readAccounts(root).map(({ name }) => name);
  const found = await Promise.all(names.map((name) => sessions(name).exists()));
  return names.filter((_, at) => found[at]);
}
export const mainIsSignedIn = async (
  root: string,
  sessions: Sessions,
): Promise<boolean> => savedKeys(root) !== null && sessions(MAIN_ACCOUNT).exists();

const answers = (port: number) =>
  fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) }).then(
    () => true,
    () => false,
  );

/** The usual port, or the next free one when another program holds it. */
function freePort(): number {
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) {
    try {
      void Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response() }).stop(
        true,
      );
      return port;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'))
        throw error;
    }
  }
  throw new AppError('NO_FREE_PORT', {
    message: `The ports from ${DEFAULT_PORT} to ${DEFAULT_PORT + 19} are all in use.`,
    status: 409,
  });
}

/** Never replaces a configuration file. A person may have settings of their own in it. */
function saveKeys(root: string, keys: ApiKeys) {
  const file = join(root, '.env');
  if (existsSync(file))
    throw new AppError('CONFIGURATION_INCOMPLETE', {
      message: `${file} exists without TG_API_ID and TG_API_HASH.`,
      status: 409,
      hint: 'Add both values to that file, then run this command again.',
    });
  const port = freePort();
  const settings = {
    TG_API_ID: keys.apiId,
    TG_API_HASH: keys.apiHash,
    ...(port === DEFAULT_PORT ? {} : { API_PORT: port }),
  };
  writeFileAtomicSync(
    file,
    Object.entries(settings)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(''),
    { mode: 0o600 },
  );
}

/** Signs in one account. The keys are asked for only when the configuration has none. */
async function connectAccount(
  { root, sessions, person, signIn, signal }: Installation,
  account: string,
  users: ReadonlyMap<string, string> = new Map(),
) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const session = sessions(account);
  await session.check();
  const saved = savedKeys(root);
  const taken = new Map([...users].filter(([, name]) => name !== account));
  for (let refused = false; ; refused = true) {
    const keys = saved ?? (await person.keys(refused));
    const keep = async () => {
      if (!savedKeys(root)) saveKeys(root, keys);
    };
    const result = await signIn({
      session,
      keys,
      taken,
      person,
      onKeysAccepted: keep,
      signal,
    });
    if (!result.keysRefused) {
      await keep();
      rememberAccount(root, account);
      person.show({ show: 'signed-in', name: result.name });
      return;
    }
    if (saved)
      throw new AppError('API_KEYS_REFUSED', {
        message: 'Telegram does not accept the saved TG_API_ID and TG_API_HASH.',
        status: 400,
        hint: `Correct them in ${join(root, '.env')}.`,
      });
  }
}

export async function startService({ root, person, manager }: Installation) {
  if (!manager) return person.show({ show: 'manual' });
  person.show({ show: 'starting' });
  const { action } = await manager.install();
  const { startsAtBoot } = await manager.status();
  person.show({
    show: 'running',
    port: portOf(root),
    changed: action !== 'unchanged',
    startsAtBoot,
  });
}

async function requireNoService(root: string) {
  if (await answers(portOf(root)))
    throw new AppError('SERVICE_RUNNING', {
      message: 'A service still uses this account.',
      status: 409,
      hint: 'Stop it in its terminal, then run this command again.',
    });
}

/**
 * Does something that a running service would disturb: a session has one client, and a key has one reader.
 * After a failure the service that ran starts again. Returns whether this computer has an installed service.
 */
export async function whileStopped(
  installation: Installation,
  work: () => Promise<unknown>,
  patienceMs = 20_000,
): Promise<boolean> {
  const { root, person, manager } = installation;
  const { installed = false, running = false } = (await manager?.status()) ?? {};
  // A service with a signed-out session is between two attempts to start, so an installed one stops too.
  if (installed) {
    person.show({ show: 'pausing' });
    await manager?.stop();
  }
  try {
    await requireNoService(root);
    await work();
  } catch (error) {
    if (running) await startAgain(installation, error, patienceMs);
    throw error;
  }
  return installed;
}

/**
 * Signs in again, or adds an account. A listed account has a session that the service uses, so the service stops
 * for the sign-in. Nothing uses the session of a new account: the service works on, and only a finished sign-in restarts it.
 */
export async function login(
  installation: Installation,
  account = MAIN_ACCOUNT,
  patienceMs?: number,
): Promise<void> {
  const { root, manager, users } = installation;
  const connect = async () => connectAccount(installation, account, known);
  const isNew = !readAccounts(root).some(({ name }) => name === account);
  if (isNew && !(await manager?.status())?.installed) await requireNoService(root);
  const known = await users(portOf(root));
  if (isNew) await connect();
  if (await whileStopped(installation, isNew ? async () => {} : connect, patienceMs))
    await startService(installation);
}

/**
 * The reason of the failed work stays the message, also when the service cannot start again.
 * A person who has left does not wait for a service that never becomes ready: the system keeps starting it.
 */
async function startAgain(
  installation: Installation,
  reason: unknown,
  patienceMs: number,
) {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => late.reject(new Error('it is not ready yet.')),
    patienceMs,
  );
  try {
    await Promise.race([startService(installation), late.promise]);
  } catch (error) {
    const text = (cause: unknown) =>
      cause instanceof Error ? cause.message : String(cause);
    throw new AppError('SERVICE_NOT_STARTED', {
      message: text(reason),
      status: 409,
      cause: error,
      hint: `The service did not start again: ${text(error)}`,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** From nothing to a service in the background. A second run repairs what is missing and changes nothing else. */
export async function setup(installation: Installation): Promise<void> {
  const { root, person, manager, ready } = installation;
  // Another installation of the service is refused here, before the first question.
  const running = (await manager?.status())?.running ?? false;
  const port = portOf(root);
  let healthy = running && (await ready(port, 1_000));
  if (running && !healthy) {
    // The computer has just started, or the session is signed out.
    person.show({ show: 'starting' });
    healthy = await ready(port, 45_000);
  }
  if (healthy) person.show({ show: 'signed-in', name: null });
  else {
    if (running) await manager?.stop();
    await connectAccount(installation, MAIN_ACCOUNT);
  }
  await startService(installation);
}
