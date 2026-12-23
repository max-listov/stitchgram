import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNativeCommand } from "stitchkit/process";
import {
	generateAppIconIcns,
	resolveSigningIdentity,
	signMultiComponentAppBundle,
} from "stitchkit/service-host/macos";
import { repositoryRoot } from "../../core/paths";
import { stitchGramVersion } from "../../core/version";
import { iconRasterizer, readStitchGramIconSource } from "../bundle";
import { agentIcons } from "./agent-icons";
import { APP } from "./identity";
import { swiftClient } from "./swift-client";

const project = join(repositoryRoot, "macos", "StitchGramApp");
/** Spotlight skips a `.noindex` folder, so a build never appears as a second installed app. */
const buildDirectory = join(repositoryRoot, "macos", ".build.noindex");
const builtApp = join(buildDirectory, `${APP.name}.app`);
export const builtDevApp = join(buildDirectory, `${APP.name} Dev.app`);
export const appArchive = join(buildDirectory, APP.archive);

const swiftFiles = (folder: string) =>
	readdirSync(join(project, folder))
		.filter((name) => name.endsWith(".swift"))
		.sort()
		.map((name) => join(project, folder, name));

async function run(executable: string, args: string[], timeoutMs: number) {
	const result = await runNativeCommand({
		executable, args, envPolicy: "ambient", ownerLoss: "terminate",
		timeoutMs, capture: true, maxOutputBytes: 4 * 1024 * 1024,
	});
	const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
	if (result.exitCode !== 0)
		throw new Error(`${executable} failed (${result.exitCode}):\n${text(result.stderr) || text(result.stdout)}`);
	return text(result.stdout);
}

/** Compiles the app, or a program that uses the app's sources: its checks or its screenshots. */
export async function compileApp(kind: "release" | "dev" | "Tests" | "Snapshots"): Promise<string> {
	mkdirSync(buildDirectory, { recursive: true });
	const generated = { ...swiftClient(), "AgentMarks.swift": agentIcons() };
	// The folder belongs to the build, so a file that is no longer generated cannot stay in the app.
	const generatedDirectory = join(buildDirectory, "Generated");
	rmSync(generatedDirectory, { recursive: true, force: true });
	for (const [name, source] of Object.entries(generated)) await Bun.write(join(generatedDirectory, name), source);
	const output = join(buildDirectory, `StitchGram-${kind}`);
	const helper = kind === "Tests" || kind === "Snapshots";
	await run("/usr/bin/xcrun", [
		"swiftc", "-swift-version", "6", "-parse-as-library", "-warnings-as-errors",
		"-target", `arm64-apple-macosx${APP.minimumSystem}`, "-module-name", `StitchGram${helper ? kind : ""}`,
		...(kind === "release" ? ["-O", "-whole-module-optimization"] : ["-Onone"]),
		...(helper ? ["-D", "CHECKS"] : []),
		...swiftFiles("Sources"), ...(helper ? swiftFiles(kind) : []),
		...Object.keys(generated).map((name) => join(generatedDirectory, name)), "-o", output,
	], 300_000);
	return output;
}

export async function buildApp(options: { dev?: boolean; identity?: string } = {}) {
	const identity = await resolveSigningIdentity(options.identity ? { identity: options.identity } : {});
	const binary = await compileApp(options.dev ? "dev" : "release");
	const appPath = options.dev ? builtDevApp : builtApp;
	const bundleId = options.dev ? `${APP.bundleId}.dev` : APP.bundleId;
	const name = options.dev ? `${APP.name} Dev` : APP.name;
	rmSync(appPath, { recursive: true, force: true });
	const contents = join(appPath, "Contents");
	for (const folder of ["MacOS", "Resources"]) mkdirSync(join(contents, folder), { recursive: true });
	const executable = join(contents, "MacOS", APP.executable);
	copyFileSync(binary, executable);
	chmodSync(executable, 0o755);
	const icons = join(buildDirectory, "AppIcon.icns");
	if (!existsSync(icons)) {
		const rasterizeSvg = iconRasterizer();
		await generateAppIconIcns({
			source: readStitchGramIconSource(), outputPath: icons,
			...(rasterizeSvg ? { rasterizeSvg } : {}),
		});
	}
	copyFileSync(icons, join(contents, "Resources", "AppIcon.icns"));
	await Bun.write(join(contents, "Info.plist"), infoPlist(name, bundleId));
	await run("/usr/bin/plutil", ["-lint", join(contents, "Info.plist")], 10_000);
	const signed = await signMultiComponentAppBundle({
		bundlePath: appPath, expectedBundleId: bundleId, identity,
		components: [], hardenedRuntime: true, timestamp: !options.dev,
	});
	return { appPath, bundleId, identity: signed.identity };
}

function infoPlist(name: string, bundleId: string): string {
	const strings = {
		CFBundleDevelopmentRegion: "en", CFBundleDisplayName: name, CFBundleExecutable: APP.executable,
		CFBundleIconFile: "AppIcon", CFBundleIdentifier: bundleId, CFBundleInfoDictionaryVersion: "6.0",
		CFBundleName: name, CFBundlePackageType: "APPL", CFBundleShortVersionString: stitchGramVersion,
		CFBundleVersion: stitchGramVersion, LSMinimumSystemVersion: APP.minimumSystem,
		NSPrincipalClass: "NSApplication",
		NSLocalNetworkUsageDescription: "StitchGram can show a service that runs on another computer in your network.",
	};
	const body = [
		...Object.entries(strings).map(([key, value]) => `<key>${key}</key><string>${value}</string>`),
		"<key>LSUIElement</key><true/>",
		"<key>NSHighResolutionCapable</key><true/>",
		// The service address can be plain HTTP on a private network.
		"<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>",
	].join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${body}
</dict></plist>
`;
}

/** Packs the signed app into the archive that the macOS CLI carries. */
export async function packApp(): Promise<string> {
	rmSync(appArchive, { force: true });
	await run("/usr/bin/ditto", ["-c", "-k", "--keepParent", builtApp, appArchive], 60_000);
	return appArchive;
}

export async function runProgram(path: string, args: string[], env: Record<string, string> = {}) {
	const child = Bun.spawn([path, ...args], {
		cwd: tmpdir(), env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit", timeout: 60_000,
	});
	if ((await child.exited) !== 0) throw new Error(`${path} failed`);
}
