import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { runNativeCommand } from "stitchkit/process";
import {
	ensureSignedBundle,
	type EnsureSignedBundleResult,
	type MacosIconSource,
	verifySignedBundle,
} from "stitchkit/service-host/macos";
import { repositoryRoot } from "../core/paths";
import { stitchGramVersion } from "../core/version";
import { serverEntry } from "../host/service";

export const STITCHGRAM_APP = {
	name: "StitchGram Service",
	bundleId: "com.stitchgram.service",
	label: "com.stitchgram.service",
	executable: "stitchgram-launcher",
	version: stitchGramVersion,
	iconBackground: "#EBF5FF",
} as const;

export interface BundlePaths {
	appsDir: string;
	appPath: string;
	launcherPath: string;
	avatarPngPath: string;
}

export function defaultBundlePaths(home = homedir()): BundlePaths {
	const appsDir = join(home, "Applications");
	const appPath = join(appsDir, `${STITCHGRAM_APP.name}.app`);
	return {
		appsDir,
		appPath,
		launcherPath: join(appPath, "Contents", "MacOS", STITCHGRAM_APP.executable),
		avatarPngPath: join(repositoryRoot, "docs", "brand", "avatar.png"),
	};
}

export function iconRasterizer() {
	const path = findRsvgConvert();
	return path ? createRsvgRasterizer(path) : undefined;
}

function findRsvgConvert(): string | null {
	for (const candidate of [
		Bun.which("rsvg-convert"),
		"/opt/homebrew/bin/rsvg-convert",
		"/usr/local/bin/rsvg-convert",
	]) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	return null;
}

function createRsvgRasterizer(rsvgPath: string) {
	return async (svg: string, sizePx: number, outPngPath: string): Promise<void> => {
		const work = await mkdtemp(join(tmpdir(), "stitchgram-rsvg-"));
		try {
			const svgPath = join(work, "icon.svg");
			writeFileSync(svgPath, svg);
			const res = await runNativeCommand({
				executable: rsvgPath,
				args: ["-w", String(sizePx), "-h", String(sizePx), svgPath, "-o", outPngPath],
				envPolicy: "ambient",
				ownerLoss: "terminate",
				timeoutMs: 30_000,
				capture: true,
				maxOutputBytes: 1024 * 1024,
			});
			if (res.exitCode !== 0) {
				const stderr = new TextDecoder().decode(res.stderr).trim();
				throw new Error(`rsvg-convert failed: ${stderr || `exit ${res.exitCode ?? "null"}`}`);
			}
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	};
}

export function readStitchGramIconSource(
	avatarPngPath = defaultBundlePaths().avatarPngPath,
): MacosIconSource {
	if (!existsSync(avatarPngPath)) {
		throw new Error(`StitchGram brand icon not found at ${avatarPngPath}`);
	}
	return {
		kind: "png",
		bytes: new Uint8Array(readFileSync(avatarPngPath)),
		applySquircleFrame: true,
		backgroundColor: STITCHGRAM_APP.iconBackground,
	};
}

export async function ensureStitchGramAppBundle(options: {
	bunPath: string;
	workingDirectory: string;
	appsDir?: string;
	identity?: string | null;
	expectedTeamId?: string;
	force?: boolean;
}): Promise<EnsureSignedBundleResult & { launcherPath: string }> {
	const defaults = defaultBundlePaths();
	const appsDir = options.appsDir ?? defaults.appsDir;
	const bundlePath = join(appsDir, `${STITCHGRAM_APP.name}.app`);
	const launcherPath = join(bundlePath, "Contents", "MacOS", STITCHGRAM_APP.executable);
	const rasterizeSvg = iconRasterizer();

	const result = await ensureSignedBundle({
		bundlePath,
		bundleIdentifier: STITCHGRAM_APP.bundleId,
		bundleName: STITCHGRAM_APP.name,
		displayName: STITCHGRAM_APP.name,
		executableName: STITCHGRAM_APP.executable,
		bundleVersion: STITCHGRAM_APP.version,
		shortVersionString: STITCHGRAM_APP.version,
		lsBackgroundOnly: true,
		requireHardenedRuntime: true,
		extraInfoPlistEntries: {
			NSLocalNetworkUsageDescription:
				"StitchGram serves its local Telegram account API on this Mac.",
		},
		icon: readStitchGramIconSource(defaults.avatarPngPath),
		launcher: {
			targetExecutable: options.bunPath,
			fixedArgs: [serverEntry],
			forwardArgv: false,
			requireLaunchdParent: true,
			workingDirectory: options.workingDirectory,
		},
		...(options.identity !== undefined ? { signingIdentity: options.identity } : {}),
		...(options.expectedTeamId ? { expectedTeamId: options.expectedTeamId } : {}),
		...(options.force ? { force: true } : {}),
		...(rasterizeSvg ? { adapter: { rasterizeSvg } } : {}),
	});

	return { ...result, launcherPath };
}

export function verifyStitchGramBundleSignature(
	appPath = defaultBundlePaths().appPath,
	expectedTeamId?: string,
) {
	return verifySignedBundle({
		bundlePath: appPath,
		expectedBundleId: STITCHGRAM_APP.bundleId,
		requireHardenedRuntime: true,
		...(expectedTeamId ? { expectedTeamId } : {}),
	});
}
