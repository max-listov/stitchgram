import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomicSync } from "stitchkit/files";
import { z } from "zod";

const SHORTEST_KEY = 32;
const profileSchema = z.looseObject({ url: z.url(), token: z.string() });
type Profile = z.infer<typeof profileSchema>;

const newKey = () => randomBytes(32).toString("base64url");
const filesIn = (home: string) => {
	const directory = join(home, ".config/stitchgram");
	const profiles = join(directory, "profiles");
	return { directory, profiles, key: join(directory, "operator.key"), local: join(profiles, "local.json") };
};
const readProfile = (path: string): Profile => profileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
const writeProfile = (path: string, profile: Profile) =>
	writeFileAtomicSync(path, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });

function readKey(path: string): string {
	const file = statSync(path);
	if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0)
		throw new Error("Operator key must be owner-only");
	return z.string().regex(/^[A-Za-z0-9_-]{43}$/).parse(readFileSync(path, "utf8"));
}

/** Bootstrap only at managed server startup; no unauthenticated account API. */
export function managedOperatorKey(configured: string, port: number, home = homedir()): string {
	if (configured) {
		if (configured.length < SHORTEST_KEY)
			throw new Error(`API_AUTH_TOKEN needs at least ${SHORTEST_KEY} characters. Leave it empty and the service makes a key itself.`);
		return configured;
	}
	const files = filesIn(home);
	mkdirSync(files.directory, { recursive: true, mode: 0o700 });
	if (!existsSync(files.key)) writeFileAtomicSync(files.key, newKey(), { mode: 0o600, replace: false });
	const token = readKey(files.key);
	mkdirSync(files.profiles, { recursive: true, mode: 0o700 });
	if (!existsSync(files.local)) {
		writeProfile(files.local, { url: `http://127.0.0.1:${port}`, token });
		return token;
	}
	const profile = readProfile(files.local);
	const url = new URL(profile.url);
	if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || Number(url.port) !== port)
		throw new Error("Local profile must match the managed listener");
	if (profile.token && profile.token !== token) throw new Error("Local profile has a different operator key");
	if (!profile.token) writeProfile(files.local, { ...profile, token });
	return token;
}

/**
 * Replaces the operator key while the service is stopped, and names the other profiles that still have the
 * previous one. The `local` profile is empty in between: a start after an interruption fills it from the key file.
 */
export function replaceOperatorKey(port: number, home = homedir()): { otherProfiles: string[] } {
	const files = filesIn(home);
	const previous = managedOperatorKey("", port, home);
	const holds = (name: string) => {
		try {
			return readProfile(join(files.profiles, name)).token === previous;
		} catch {
			// A broken profile has no key that could stop working.
			return false;
		}
	};
	const otherProfiles = readdirSync(files.profiles)
		.filter((name) => name.endsWith(".json") && name !== "local.json" && holds(name))
		.map((name) => name.slice(0, -".json".length));
	writeProfile(files.local, { ...readProfile(files.local), token: "" });
	writeFileAtomicSync(files.key, newKey(), { mode: 0o600 });
	managedOperatorKey("", port, home);
	return { otherProfiles };
}
