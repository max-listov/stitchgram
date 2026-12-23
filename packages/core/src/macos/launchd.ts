import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	bootoutLaunchdJob,
	inspectLaunchdJob,
	readLaunchdPlist,
	reloadLaunchdJob,
	renderLaunchdPlist,
} from "stitchkit/service-host";
import { forgetRegistration } from "stitchkit/service-host/macos";
import { z } from "zod";
import { standalone } from "../core/paths";
import {
	buildServicePathEnv,
	programPath,
	readTheLog,
	requireSameInstallation,
	type ServiceProgram,
	servicePort,
	serviceProgram,
	waitForHttpReady,
} from "../host/service";
import {
	defaultBundlePaths,
	ensureStitchGramAppBundle,
	STITCHGRAM_APP,
	verifyStitchGramBundleSignature,
} from "./bundle";
import { serviceLogPath } from "./service-log";

export const LEGACY_DEVKIT_LABEL = "com.stitchdevkit.process.stitchgram";

/** The background service on this Mac. */
export interface MacService extends ServiceProgram {
	label: string;
	port: number;
	plistPath: string;
	logPath: string;
	/** A checkout starts Bun through its own signed launcher. A standalone program needs none. */
	launcher: boolean;
}

export function macService(overrides: Partial<MacService> = {}, home = homedir()): MacService {
	const label = overrides.label ?? STITCHGRAM_APP.label;
	return {
		label,
		port: overrides.port ?? servicePort(),
		plistPath: join(home, "Library", "LaunchAgents", `${label}.plist`),
		logPath: serviceLogPath(home),
		launcher: !standalone,
		...(overrides.command ? { command: overrides.command, workingDirectory: home, environment: {} } : serviceProgram()),
		...overrides,
	};
}

/** The program that launchd starts: the signed launcher of a checkout, or the standalone program. */
const executableOf = (service: MacService) => (service.launcher ? defaultBundlePaths().launcherPath : service.command[0]);

export function renderMacService(service: MacService, homeDir = homedir()): string {
	return renderLaunchdPlist({
		label: service.label,
		programArguments: service.launcher ? [defaultBundlePaths(homeDir).launcherPath] : service.command,
		workingDirectory: service.workingDirectory,
		environmentVariables: {
			HOME: homeDir,
			PATH: buildServicePathEnv(service.command[0], service.workingDirectory, homeDir),
			// The app runs its commands with this program, so a service from a checkout has the same buttons.
			STITCHGRAM_PROGRAM: programPath(),
			...service.environment,
		},
		keepAlive: true,
		runAtLoad: true,
		standardOutPath: service.logPath,
		standardErrorPath: service.logPath,
		throttleInterval: 2,
		exitTimeoutSec: 25,
		...(service.launcher ? { associatedBundleIdentifiers: [STITCHGRAM_APP.bundleId] } : {}),
	});
}

function currentUid(): number {
	return typeof process.getuid === "function" ? process.getuid() : 501;
}

function listPortListenerPids(port: number): number[] {
	const result = Bun.spawnSync(["/usr/sbin/lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0 && result.stdout.byteLength === 0) return [];
	return new TextDecoder()
		.decode(result.stdout)
		.split("\n")
		.map((line) => Number(line.trim()))
		.filter((pid) => Number.isInteger(pid) && pid > 0);
}

async function waitForPortRelease(port: number, timeoutMs = 28_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (listPortListenerPids(port).length === 0) return;
		await Bun.sleep(150);
	}
	throw new Error(
		`Timed out waiting for port ${port} to clear (listeners=${listPortListenerPids(port).join(",")})`,
	);
}

export function inspectStitchGramLaunchdJob(label: string = STITCHGRAM_APP.label) {
	return inspectLaunchdJob({ label, uid: currentUid(), domain: "auto" });
}

const definition = z.object({ ProgramArguments: z.array(z.string()).min(1) });

/** The program of the installed service, or null without one. */
async function installedProgram({ label, plistPath }: MacService): Promise<string | null> {
	const { program } = await inspectStitchGramLaunchdJob(label);
	if (program) return program;
	if (!existsSync(plistPath)) return null;
	return definition.parse(await readLaunchdPlist({ path: plistPath })).ProgramArguments[0] ?? null;
}

async function requireOwn(service: MacService) {
	requireSameInstallation(await installedProgram(service), executableOf(service));
}

export async function statusMacService(service = macService()) {
	const { launcher, plistPath, logPath } = service;
	await requireOwn(service);
	const job = await inspectStitchGramLaunchdJob(service.label);
	return {
		installed: existsSync(plistPath), running: job.pid !== null, startsAtBoot: existsSync(plistPath),
		...job, ...(launcher ? { appPath: defaultBundlePaths().appPath } : {}), plistPath, logPath,
	};
}

async function reload(service: MacService, content: string) {
	const job = {
		label: service.label,
		uid: currentUid(),
		domain: "auto",
		plistPath: service.plistPath,
		content,
		expectedProgram: executableOf(service),
		mode: 0o600,
		bootoutSettleTimeoutMs: 28_000,
		startupTimeoutMs: 15_000,
		stabilityMs: 2_000,
	} as const;
	try {
		const result = await reloadLaunchdJob(job);
		await waitForHttpReady(service.port);
		return result;
	} catch (error) {
		// Only the log of the service knows why it ended or is not ready. A failure of launchd explains itself.
		const inLog = error instanceof Error && /lost stability|^Timed out waiting for StitchGram/.test(error.message);
		throw inLog ? new Error(readTheLog(service.logPath), { cause: error }) : error;
	}
}

export async function installMacService(
	options: { force?: boolean; identity?: string | null } = {},
	service = macService(),
) {
	if (process.platform !== "darwin") {
		throw new Error("The LaunchAgent installation is only supported on macOS");
	}
	const { port, label, plistPath } = service;
	await requireOwn(service);
	mkdirSync(dirname(service.logPath), { recursive: true });
	mkdirSync(dirname(plistPath), { recursive: true });

	const legacy = await inspectStitchGramLaunchdJob(LEGACY_DEVKIT_LABEL);
	if (legacy.loaded || existsSync(join(dirname(plistPath), `${LEGACY_DEVKIT_LABEL}.plist`))) {
		throw new Error(
			`Refused to start a second service while legacy ${LEGACY_DEVKIT_LABEL} is still registered. Remove it first so only one process owns the Telegram session.`,
		);
	}

	const app = service.launcher
		? await ensureStitchGramAppBundle({
				bunPath: service.command[0],
				workingDirectory: service.workingDirectory,
				identity: options.identity,
				force: options.force,
			})
		: null;

	const xml = renderMacService(service);
	const nextPlistSha = createHash("sha256").update(xml).digest("hex");
	const currentPlistSha = existsSync(plistPath)
		? createHash("sha256").update(readFileSync(plistPath, "utf8")).digest("hex")
		: null;
	const current = await inspectStitchGramLaunchdJob(label);
	const details = { ...(app ? { app } : {}), plistPath, plistSha256: nextPlistSha };

	if (
		!options.force &&
		(!app || app.state === "current") &&
		currentPlistSha === nextPlistSha &&
		current.loaded &&
		current.state === "running" &&
		current.pid !== null
	) {
		return { action: "unchanged" as const, ...details, service: current };
	}

	const existingListeners = listPortListenerPids(port);
	if (!current.loaded && existingListeners.length > 0) {
		throw new Error(
			`Refused to start ${label}: port ${port} is already held by unmanaged PID(s) ${existingListeners.join(", ")}`,
		);
	}

	const reloaded = await reload(service, xml);
	return {
		action: current.loaded ? ("updated" as const) : ("installed" as const),
		...details,
		reload: reloaded,
		service: await inspectStitchGramLaunchdJob(label),
	};
}

export async function restartMacService(service = macService()) {
	if (process.platform !== "darwin") {
		throw new Error("The LaunchAgent restart is only supported on macOS");
	}
	const { plistPath, label } = service;
	if (!existsSync(plistPath)) {
		throw new Error(`LaunchAgent plist not found at ${plistPath}; install the service first`);
	}
	await requireOwn(service);
	if (service.launcher) await verifyStitchGramBundleSignature();

	const before = await inspectStitchGramLaunchdJob(label);
	const reloaded = await reload(service, readFileSync(plistPath, "utf8"));
	return {
		action: "restarted" as const,
		previousPid: before.pid,
		reload: reloaded,
		service: await inspectStitchGramLaunchdJob(label),
	};
}

export async function stopMacService(service = macService()) {
	const { label, port } = service;
	await requireOwn(service);
	const before = await inspectStitchGramLaunchdJob(label);
	if (before.loaded) {
		await bootoutLaunchdJob({ label, uid: currentUid(), domain: "auto", settleTimeoutMs: 28_000 });
		await waitForPortRelease(port);
	}
	return {
		action: "stopped" as const,
		previousPid: before.pid,
		service: await inspectStitchGramLaunchdJob(label),
	};
}

/** Removes the service only. Configuration, session, profiles and history stay. */
export async function uninstallMacService(options: { removeApp?: boolean } = {}, service = macService()) {
	const { appPath } = defaultBundlePaths();
	await stopMacService(service);
	if (existsSync(service.plistPath)) rmSync(service.plistPath, { force: true });
	if (options.removeApp && existsSync(appPath)) {
		await forgetRegistration({ bundlePath: appPath });
		rmSync(appPath, { recursive: true, force: true });
	}
	return {
		action: "uninstalled" as const,
		plistRemoved: !existsSync(service.plistPath),
		appRemoved: options.removeApp ? !existsSync(appPath) : false,
	};
}
