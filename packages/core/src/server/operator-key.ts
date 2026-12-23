import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomicSync } from 'stitchkit/files';
import { z } from 'zod';

const SHORTEST_KEY = 32;
const profileSchema = z.looseObject({ url: z.url(), token: z.string() });
type Profile = z.infer<typeof profileSchema>;

const newKey = () => randomBytes(32).toString('base64url');
const filesIn = (home: string) => {
  const directory = join(home, '.config/stitchgram');
  const profiles = join(directory, 'profiles');
  return {
    directory,
    profiles,
    key: join(directory, 'operator.key'),
    local: join(profiles, 'local.json'),
  };
};
const readProfile = (path: string): Profile =>
  profileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
const writeProfile = (path: string, profile: Profile) =>
  writeFileAtomicSync(path, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });

function readKey(path: string): string {
  const file = statSync(path);
  if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0)
    throw new Error('Operator key must be owner-only');
  return z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .parse(readFileSync(path, 'utf8'));
}

export const localProfileFile = (home = homedir()) => filesIn(home).local;

const loopback = (url: string, port: number) => {
  const { protocol, hostname, port: found } = new URL(url);
  return (
    protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) &&
    Number(found) === port
  );
};

/** The names of the profiles beside `local` that match. A broken profile matches nothing. */
function otherProfiles(
  profiles: string,
  matches: (profile: Profile) => boolean,
): string[] {
  if (!existsSync(profiles)) return [];
  return readdirSync(profiles)
    .filter((name) => {
      if (!name.endsWith('.json') || name === 'local.json') return false;
      try {
        return matches(readProfile(join(profiles, name)));
      } catch {
        return false;
      }
    })
    .map((name) => name.slice(0, -'.json'.length));
}

/** Points the `local` profile to the new port while the service is stopped, and names the others with the previous one. */
export function moveLocalProfile(
  from: number,
  to: number,
  home = homedir(),
): { otherProfiles: string[] } {
  const { local, profiles } = filesIn(home);
  if (existsSync(local)) {
    const profile = readProfile(local);
    if (loopback(profile.url, from)) {
      const url = new URL(profile.url);
      url.port = String(to);
      writeProfile(local, { ...profile, url: url.origin });
    }
  }
  return { otherProfiles: otherProfiles(profiles, ({ url }) => loopback(url, from)) };
}

/** Bootstrap only at managed server startup; no unauthenticated account API. */
export function managedOperatorKey(
  configured: string,
  port: number,
  home = homedir(),
): string {
  if (configured) {
    if (configured.length < SHORTEST_KEY)
      throw new Error(
        `API_AUTH_TOKEN needs at least ${SHORTEST_KEY} characters. Leave it empty and the service makes a key itself.`,
      );
    return configured;
  }
  const files = filesIn(home);
  mkdirSync(files.directory, { recursive: true, mode: 0o700 });
  if (!existsSync(files.key))
    writeFileAtomicSync(files.key, newKey(), { mode: 0o600, replace: false });
  const token = readKey(files.key);
  mkdirSync(files.profiles, { recursive: true, mode: 0o700 });
  if (!existsSync(files.local)) {
    writeProfile(files.local, { url: `http://127.0.0.1:${port}`, token });
    return token;
  }
  const profile = readProfile(files.local);
  if (!loopback(profile.url, port))
    throw new Error('Local profile must match the managed listener');
  if (profile.token && profile.token !== token)
    throw new Error('Local profile has a different operator key');
  if (!profile.token) writeProfile(files.local, { ...profile, token });
  return token;
}

/**
 * Replaces the operator key while the service is stopped, and names the other profiles that still have the
 * previous one. The `local` profile is empty in between: a start after an interruption fills it from the key file.
 */
export function replaceOperatorKey(
  port: number,
  home = homedir(),
): { otherProfiles: string[] } {
  const files = filesIn(home);
  const previous = managedOperatorKey('', port, home);
  const others = otherProfiles(files.profiles, ({ token }) => token === previous);
  writeProfile(files.local, { ...readProfile(files.local), token: '' });
  writeFileAtomicSync(files.key, newKey(), { mode: 0o600 });
  managedOperatorKey('', port, home);
  return { otherProfiles: others };
}
