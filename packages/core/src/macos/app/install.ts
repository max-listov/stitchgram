import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "stitchkit/contract";
import { runNativeCommand } from "stitchkit/process";
import { forgetRegistration, replaceAppBundle, verifySignedBundle } from "stitchkit/service-host/macos";
import { stitchGramVersion } from "../../core/version";
import { APP } from "./identity";

const installedApp = (home = homedir()) => join(home, "Applications", `${APP.name}.app`);

function refuse(message: string, hint?: string): never {
	throw new AppError("APP_NOT_AVAILABLE", { message, status: 400, ...(hint ? { hint } : {}) });
}
function requireMac() {
	if (process.platform !== "darwin")
		refuse("The StitchGram app needs macOS.", "On this system the service and every CLI command work without the app.");
}

async function run(executable: string, args: string[]) {
	const result = await runNativeCommand({
		executable, args, envPolicy: "ambient", ownerLoss: "terminate",
		timeoutMs: 60_000, capture: true, maxOutputBytes: 1024 * 1024,
	});
	const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
	if (result.exitCode !== 0) refuse(`${executable} failed: ${text(result.stderr) || `exit ${result.exitCode}`}`);
	return text(result.stdout);
}
const plist = (app: string, key: string) =>
	run("/usr/bin/plutil", ["-extract", key, "raw", join(app, "Contents", "Info.plist")]);

/** Processes that run the installed app. The service has another executable and is never matched. */
async function appPids(app: string): Promise<number[]> {
	const text = await run("/bin/ps", ["-axo", "pid=,comm="]);
	const executable = join(app, "Contents", "MacOS", APP.executable);
	return text.split("\n").flatMap((line) => {
		const [, pid, command] = /^\s*(\d+)\s+(.+)$/.exec(line) ?? [];
		return command === executable ? [Number(pid)] : [];
	});
}
async function quit(app: string): Promise<boolean> {
	const pids = await appPids(app);
	for (const pid of pids) process.kill(pid, "SIGTERM");
	const deadline = Date.now() + 10_000;
	while ((await appPids(app)).length > 0) {
		if (Date.now() > deadline) refuse("The running app did not quit.", "Choose Quit Completely in its menu bar menu and try again.");
		await Bun.sleep(100);
	}
	return pids.length > 0;
}

/** Another product, or the service launcher, can own the same path. */
async function requireOwn(app: string) {
	if (!existsSync(app)) return;
	const owner = await plist(app, "CFBundleIdentifier");
	if (owner !== APP.bundleId)
		refuse(`${app} belongs to ${owner || "an unknown app"}.`, "Move that app away, then install again.");
}

export async function appStatus(app = installedApp()) {
	requireMac();
	const installed = existsSync(app) && (await plist(app, "CFBundleIdentifier")) === APP.bundleId;
	return {
		installed,
		version: installed ? await plist(app, "CFBundleShortVersionString") : null,
		running: installed && (await appPids(app)).length > 0,
		path: app,
	};
}

export async function installApp(archive: Blob, options: { app?: string; open?: boolean; unlessVersion?: string | null } = {}) {
	requireMac();
	const app = options.app ?? installedApp();
	await requireOwn(app);
	if (options.unlessVersion === stitchGramVersion) return { action: "unchanged" as const, ...(await appStatus(app)) };
	const work = await mkdtemp(join(tmpdir(), "stitchgram-app-"));
	try {
		const zip = join(work, APP.archive);
		await Bun.write(zip, archive);
		// Checked before the running app quits: a damaged archive changes nothing.
		const check = async (path: string) => {
			await verifySignedBundle({ bundlePath: path, expectedBundleId: APP.bundleId, requireHardenedRuntime: true });
		};
		const unpacked = join(work, "unpacked.noindex");
		await run("/usr/bin/ditto", ["-x", "-k", zip, unpacked]);
		const [name] = await readdir(unpacked);
		if (!name) refuse("The app archive is empty.");
		await check(join(unpacked, name));
		await quit(app);
		const { mode } = await replaceAppBundle({
			bundlePath: app,
			bundleIdentifier: APP.bundleId,
			async stage(target) {
				await run("/usr/bin/ditto", [join(unpacked, name), target]);
			},
			verify: check,
		});
		if (options.open !== false) await run("/usr/bin/open", [app]);
		return { action: mode === "installed" ? ("installed" as const) : ("updated" as const), ...(await appStatus(app)) };
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

/** Removes the app only. The service, profiles and journal stay. */
export async function uninstallApp(app = installedApp()) {
	requireMac();
	await requireOwn(app);
	if (existsSync(app)) {
		await quit(app);
		await forgetRegistration({ bundlePath: app });
		await rm(app, { recursive: true });
	}
	return { action: "uninstalled" as const, ...(await appStatus(app)) };
}

/** The macOS build of the CLI carries the signed app. Other builds do not. */
const embeddedApp = () => Bun.embeddedFiles.find((blob) => "name" in blob && String(blob.name).endsWith(APP.archive));

export const hasBundledApp = () => process.platform === "darwin" && embeddedApp() !== undefined;

export function bundledApp(): Blob {
	requireMac();
	return embeddedApp() ?? refuse("This CLI was built without the app.", "Run `bun run app:install` in the StitchGram checkout.");
}
