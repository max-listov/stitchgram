import { readdir, readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";
import type { ActivityEntry } from "@stitchgram/shared";

type CallerProcess = NonNullable<ActivityEntry["process"]>;

/** Finds the socket inode whose local port is `port` in `/proc/net/tcp` or `/proc/net/tcp6`. */
export function inodeInProcNet(text: string, port: number): string | null {
	const suffix = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
	for (const line of text.split("\n").slice(1)) {
		const fields = line.trim().split(/\s+/);
		if (fields[1]?.endsWith(suffix) && fields[3] === "01") return fields[9] ?? null;
	}
	return null;
}

async function onLinux(port: number): Promise<CallerProcess | null> {
	const tables = await Promise.all(
		["/proc/net/tcp", "/proc/net/tcp6"].map((path) => readFile(path, "utf8").catch(() => "")),
	);
	const inode = tables.map((table) => inodeInProcNet(table, port)).find((value) => value !== null);
	if (!inode) return null;
	for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/.test(name))) {
		if (Number(pid) === process.pid) continue;
		// Processes of other users and finished processes cannot be read.
		const files = await readdir(`/proc/${pid}/fd`).catch(() => []);
		for (const file of files) {
			if ((await readlink(`/proc/${pid}/fd/${file}`).catch(() => "")) !== `socket:[${inode}]`) continue;
			const [name, cwd] = await Promise.all([
				readFile(`/proc/${pid}/comm`, "utf8").catch(() => ""),
				readlink(`/proc/${pid}/cwd`).catch(() => null),
			]);
			return { pid: Number(pid), command: basename(name.trim()) || "unknown", cwd };
		}
	}
	return null;
}

const REMEMBER_MS = 30_000;
const recent = new Map<number, { at: number; lookup: Promise<CallerProcess | null> }>();

/**
 * Names the local process behind a loopback connection. Arguments are not read:
 * they can contain credentials.
 */
export function callerProcess(port: number): Promise<CallerProcess | null> {
	const now = Date.now();
	for (const [key, value] of recent) if (now - value.at > REMEMBER_MS) recent.delete(key);
	const known = recent.get(port);
	if (known) return known.lookup;
	const lookup =
		process.platform === "darwin" ? import("./process-darwin").then(({ connectionOwner }) => connectionOwner(port))
		: process.platform === "linux" ? onLinux(port)
		: Promise.resolve(null);
	recent.set(port, { at: now, lookup });
	return lookup;
}
