import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MAIN_ACCOUNT, type SessionProblem } from '@stitchgram/shared';
import { isOwnerOnly, writeFileAtomic } from 'stitchkit/files';
import { commandPrefix } from './paths';

/**
 * The session cannot be used as it is. Another attempt cannot repair it, only the operator can. The message is fixed and
 * says what to do, so the log shows it as it is.
 */
export class SessionRejected extends Error {
  constructor(
    readonly code: SessionProblem,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** The refused session behind a failed start, if that is what stopped it. */
export function sessionRejection(error: unknown): SessionRejected | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if (cause instanceof SessionRejected) return cause;
  return undefined;
}

/** Where the session of one account is kept. Whoever reads it owns the account. */
export interface SessionStore {
  /** Finds out without reading the session, so macOS never asks a person here. */
  exists(): Promise<boolean>;
  /** Empty when there is none. Signing in or out also reads a file that others could reach, because the file does not survive that. */
  read(allowOpen?: boolean): Promise<string>;
  write(session: string): Promise<void>;
  /** Deletes the file of an earlier version. Until then that version could still start and find its session. */
  forgetEarlier(): Promise<void>;
  remove(): Promise<void>;
  /** Fails when nothing can be written here. Runs before a person signs in, not after. */
  check(): Promise<void>;
}
export type Sessions = (account: string) => SessionStore;

interface SecretStore {
  get(item: { service: string; name: string }): Promise<string | null>;
  set(item: { service: string; name: string; value: string }): Promise<void>;
  delete(item: { service: string; name: string }): Promise<boolean>;
}

export const sessionFile = (root: string, account: string) =>
  join(root, account === MAIN_ACCOUNT ? 'session.txt' : `session.${account}.txt`);

/** macOS has the login keychain. A Linux server has nothing like it without a desktop, so there it is a private file. */
export function accountSessions(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Sessions {
  return (account) => {
    const file = fileSession(sessionFile(root, account));
    return platform === 'darwin' ? keychainSession(`${account} in ${root}`, file) : file;
  };
}

export function fileSession(path: string): SessionStore {
  return {
    exists: async () => (await readPrivate(path, true)) !== '',
    read: (allowOpen = false) => readPrivate(path, allowOpen),
    write: (session) =>
      writeFileAtomic(path, session, { mode: 0o600, durability: 'directory' }).then(
        () => undefined,
      ),
    forgetEarlier: async () => {},
    remove: () => rm(path, { force: true }),
    check: async () => {},
  };
}

/** The service takes the file only when no other user could have read or placed it. */
async function readPrivate(path: string, allowOpen: boolean): Promise<string> {
  const file = await open(path, 'r').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw unreadable(error);
  });
  if (!file) return '';
  try {
    const info = await file.stat();
    if (!info.isFile()) throw unreadable();
    if (!allowOpen && !isOwnerOnly(info))
      throw new SessionRejected(
        'SESSION_NOT_PRIVATE',
        `Other users of this computer can reach the Telegram session file. Run chmod 600 on it, or sign in again: ${commandPrefix} login`,
      );
    return (await file.readFile('utf8')).trim();
  } finally {
    await file.close();
  }
}
const unreadable = (cause?: unknown) =>
  new SessionRejected(
    'SESSION_MISSING',
    'The Telegram session file cannot be read. Check its owner.',
    { cause },
  );

const SERVICE = 'StitchGram';
const NOT_FOUND = 44;

/**
 * An item that only this program reads without a question from macOS. `earlier` is the file of versions up to 0.3.1.
 * It is read first and stays until the service of this version is ready, because an update that fails goes back.
 */
export function keychainSession(
  name: string,
  earlier: SessionStore,
  secrets: SecretStore = Bun.secrets,
): SessionStore {
  const item = { service: SERVICE, name };
  const load = async () => (await unlocked(secrets.get(item))) ?? '';
  return {
    exists: async () => (await earlier.exists()) || (await inKeychain(name)),
    read: async (allowOpen) => (await earlier.read(allowOpen)) || (await load()),
    async write(session) {
      if ((await load()) !== session) {
        await unlocked(secrets.set({ ...item, value: session }));
        if ((await load()) !== session)
          throw new Error('The keychain did not keep the session');
      }
    },
    forgetEarlier: earlier.remove,
    async remove() {
      await unlocked(secrets.delete(item));
      await earlier.remove();
    },
    async check() {
      const trial = { service: SERVICE, name: `${name}, check` };
      await unlocked(secrets.set({ ...trial, value: 'check' }));
      await unlocked(secrets.delete(trial));
    },
  };
}

async function unlocked<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (cause) {
    throw new SessionRejected(
      'SESSION_LOCKED',
      'macOS does not open the login keychain for StitchGram, and the Telegram session is there. Unlock it with `security unlock-keychain`, then try again.',
      { cause },
    );
  }
}

/** Reads no secret, so it also works while the keychain is locked. */
async function inKeychain(name: string): Promise<boolean> {
  const child = spawn(
    '/usr/bin/security',
    ['find-generic-password', '-s', SERVICE, '-a', name],
    { stdio: 'ignore', timeout: 10_000 },
  );
  const [code] = await once(child, 'close');
  if (code !== 0 && code !== NOT_FOUND)
    throw new SessionRejected(
      'SESSION_LOCKED',
      'macOS did not answer whether the login keychain has a Telegram session.',
    );
  return code === 0;
}
