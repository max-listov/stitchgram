import { homedir } from "node:os";
import { join } from "node:path";
import { AppError } from "stitchkit/contract";
import { runNativeCommand } from "stitchkit/process";
import { isLoopback } from "../activity/identity";
import { originFromRequest } from "../activity/journal";
import { standalone } from "../core/paths";
import { APP } from "../macos/app/identity";

const refuse = (message: string, cause?: unknown) => new AppError("OWNER_APP_REQUIRED", { message, status: 403, cause });

async function codesign(...args: string[]) {
	const { exitCode, stderr } = await runNativeCommand({
		executable: "/usr/bin/codesign", args,
		envPolicy: "ambient", ownerLoss: "terminate", timeoutMs: 5_000, capture: true, maxOutputBytes: 64 * 1024,
	});
	return { passed: exitCode === 0, text: new TextDecoder().decode(stderr) };
}

/** Reads the Team ID in a signature. An ad-hoc signature has none. */
export interface TeamSources {
	program: () => Promise<string | null>;
	launcher: () => Promise<string | null>;
}
const signatures: TeamSources = {
	// The running process and not its file: an update replaces the file while the old program still runs.
	program: async () => {
		const { parseCodesignDetails } = await import("stitchkit/service-host/macos");
		return parseCodesignDetails((await codesign("-dvvv", String(process.pid))).text).teamIdentifier;
	},
	launcher: async () => {
		const { verifyStitchGramBundleSignature } = await import("../macos/bundle");
		return (await verifyStitchGramBundleSignature()).teamIdentifier;
	},
};
const UNSIGNED = {
	program: "This StitchGram program has no Developer ID signature, so it cannot check the app. Install a signed release.",
	launcher: "This service has no signed launcher, so it cannot check the app. Run “bun run service:install” in the checkout.",
};
const TEAM = /^[A-Z0-9]{10}$/;

/**
 * The developer who signed this service. A standalone program signs for itself. A checkout runs Bun,
 * which has the signature of Bun's author, so there the launcher of the service signs for it.
 */
export async function expectedTeam(isStandalone: boolean, sources: TeamSources): Promise<string> {
	const source = isStandalone ? "program" : "launcher";
	const team = await sources[source]().catch((error) => { throw refuse(UNSIGNED[source], error); });
	if (team === null || !TEAM.test(team)) throw refuse(UNSIGNED[source]);
	return team;
}

/** Keeps the first good answer. A failure is not kept, so a repaired installation works without a restart. */
export function onceKnown<Value>(read: () => Promise<Value>): () => Promise<Value> {
	let known: Promise<Value> | undefined;
	return () => {
		known ??= read().catch((error) => {
			known = undefined;
			throw error;
		});
		return known;
	};
}
const serviceTeam = onceKnown(() => expectedTeam(standalone, signatures));

/** The app's own identifier, signed with the Developer ID of this team. */
export function appRequirement(team: string): string {
	if (!TEAM.test(team)) throw new Error("A Team ID has ten letters and digits");
	return [
		`identifier "${APP.bundleId}"`, "anchor apple generic",
		"certificate 1[field.1.2.840.113635.100.6.2.6] exists",
		"certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
		`certificate leaf[subject.OU] = "${team}"`,
	].join(" and ");
}

const installedExecutable = () =>
	join(homedir(), "Applications", `${APP.name}.app`, "Contents", "MacOS", APP.executable);

/**
 * Whether this process runs the file of the installed app. When it does and its signature is not
 * the one of this service, the refusal says why.
 */
export async function runsInstalledApp(pid: number, installed = installedExecutable(), team = serviceTeam): Promise<boolean> {
	const { executableOf } = await import("../activity/process-darwin");
	if (executableOf(pid) !== installed) return false;
	const { passed, text } = await codesign("--verify", `-R=${appRequirement(await team())}`, String(pid));
	if (!passed)
		throw refuse("The StitchGram app and the service are not signed by the same developer. Install both from the same release or checkout.", text.trim());
	return true;
}

/**
 * Whether the request comes from the installed app on this Mac. The caller cannot claim it:
 * the system says which process holds the other end of the connection, and the signature
 * says what that process is.
 */
export async function fromOwnerApp(request: Request | undefined): Promise<boolean> {
	if (process.platform !== "darwin" || !request) return false;
	const { peer } = originFromRequest(request);
	if (!peer || !isLoopback(peer.address)) return false;
	const { connectionOwner } = await import("../activity/process-darwin");
	const owner = connectionOwner(peer.port);
	return !!owner && (await runsInstalledApp(owner.pid));
}

export async function requireOwnerApp(request: Request | undefined, trusted = fromOwnerApp): Promise<void> {
	if (!(await trusted(request)))
		throw refuse("Only the installed StitchGram app on the service's Mac can do this.");
}
