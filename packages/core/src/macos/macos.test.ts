import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	compileMacosLauncher,
	LAUNCHER_EXIT_NOT_LAUNCHD,
	renderMacosLauncherSource,
} from "stitchkit/service-host/macos";
import { programPath } from "../host/service";
import { readStitchGramIconSource, STITCHGRAM_APP } from "./bundle";
import { macService, renderMacService } from "./launchd";
import {
	defaultExpectedOwner,
	evaluateServiceOwner,
	parseBtmEntries,
	type ServiceOwnerSnapshot,
} from "./verify";

// macOS lists login items with the numeric user ID in place of the home folder name.
const loginItemsHome = "/Users/501";
const EXPECTED = {
	...defaultExpectedOwner("/Users/example"),
	workingDirectory: "/srv/stitchgram/packages/core",
	port: 3033,
};

function healthySnapshot(): ServiceOwnerSnapshot {
	return {
		plist: {
			Label: EXPECTED.label,
			AssociatedBundleIdentifiers: [EXPECTED.bundleId],
			ProgramArguments: [EXPECTED.launcherPath],
			WorkingDirectory: EXPECTED.workingDirectory,
			KeepAlive: true,
			RunAtLoad: true,
			ExitTimeOut: 25,
			mode: "600",
		},
		legacyDevkitPlistPresent: false,
		legacyDevkitLaunchdLoaded: false,
		bundle: {
			signature: {
				bundlePath: EXPECTED.appPath,
				identifier: EXPECTED.bundleId,
				teamIdentifier: "TEAM123456",
				cdHash: "0123456789abcdef0123456789abcdef01234567",
				authorities: ["Developer ID Application: Example Developer (TEAM123456)"],
				hasHardenedRuntime: true,
			},
			signatureError: null,
			infoBundleId: EXPECTED.bundleId,
			infoExecutable: STITCHGRAM_APP.executable,
			iconName: "AppIcon.icns",
			iconFileExists: true,
			iconSha256Base64: "abc==",
			sealedHash2: "abc==",
			iconHashMatchesSealed: true,
			nsWorkspaceIconValid: true,
			nsWorkspaceIconSummary: "32.0x32.0:32",
			spotlightBundlePaths: [EXPECTED.appPath],
		},
		process: {
			launchd: {
				loaded: true,
				state: "running",
				pid: 51001,
				program: EXPECTED.launcherPath,
			},
			listeners: [{ pid: 51002, command: "bun", address: "127.0.0.1:3033" }],
			serverPids: [51002],
			sqlitePids: [51002],
			mainPpid: 1,
			listenerPpid: 51001,
			subtree: {
				status: "attributed",
				rootPid: 51001,
				expectedBundlePath: EXPECTED.appPath,
				checked: [
					{
						status: "attributed",
						pid: 51001,
						responsiblePid: 51001,
						responsiblePath: EXPECTED.launcherPath,
						expectedBundlePath: EXPECTED.appPath,
					},
					{
						status: "attributed",
						pid: 51002,
						responsiblePid: 51001,
						responsiblePath: EXPECTED.launcherPath,
						expectedBundlePath: EXPECTED.appPath,
					},
				],
				misattributed: [],
				unavailable: [],
				gonePids: [],
			},
		},
		loginItems: { legacyEntries: [], entries: [
			{
				name: "StitchGram Service",
				developerName: "Example Developer",
				teamIdentifier: "TEAM123456",
				disposition: "[enabled, allowed, not notified] (0x3)",
				enabled: true,
				identifier: EXPECTED.btmIdentifier,
				url: `${loginItemsHome}/Library/LaunchAgents/com.stitchgram.service.plist`,
				executablePath:
					`${loginItemsHome}/Applications/StitchGram Service.app/Contents/MacOS/stitchgram-launcher`,
				normalizedExecutablePath: EXPECTED.launcherPath,
				assocBundleIds: [EXPECTED.bundleId],
				parentIdentifier: EXPECTED.btmParentId,
				generation: 1,
			},
		] },
		httpCli: {
			origin: "http://127.0.0.1:3033",
			profileUrl: "http://127.0.0.1:3033",
			unauthStatus: 401,
			authStatus: 200,
			ready: true,
			health: "healthy",
			epoch: "epoch-1",
			telegramConnected: true,
			telegramState: "connected",
			cliEventsOk: true,
		},
	};
}

describe("StitchGram macOS service configuration via StitchKit", () => {
	test("renders LaunchAgent plist with AssociatedBundleIdentifiers, launcher-only argv and ExitTimeOut", () => {
		const xml = renderMacService(macService({
			command: ["/Users/example/.bun/bin/bun", "src/server/index.ts"],
			workingDirectory: EXPECTED.workingDirectory, port: 3033,
		}, "/Users/example"), "/Users/example");
		expect(xml).toContain("<string>com.stitchgram.service</string>");
		expect(xml).toContain("<key>AssociatedBundleIdentifiers</key>");
		expect(xml).toContain(`<string>${EXPECTED.launcherPath}</string>`);
		expect(xml).toContain("<key>ExitTimeOut</key>");
		expect(xml).toContain("<integer>25</integer>");
		// The app starts this file itself, so it needs the permission to run.
		expect(xml).toMatch(/<key>STITCHGRAM_PROGRAM<\/key>\s*<string>.*\/packages\/core\/src\/cli\/index\.ts<\/string>/);
		expect(statSync(programPath()).mode & 0o111).toBe(0o111);
	});

	test("a standalone program runs without the launcher, and an update changes the definition", () => {
		const render = (build: string) => renderMacService(macService({
			command: ["/Users/example/.local/bin/stitchgram", "serve"], environment: { STITCHGRAM_BUILD: build },
			workingDirectory: "/Users/example/.config/stitchgram", port: 3033, launcher: false,
		}, "/Users/example"), "/Users/example");
		const xml = render("first");
		expect(xml).toContain("<string>/Users/example/.local/bin/stitchgram</string>\n      <string>serve</string>");
		expect(xml).not.toContain(".app/Contents");
		expect(xml).not.toContain("AssociatedBundleIdentifiers");
		expect(xml).not.toBe(render("second"));
	});

	test("reads brand PNG icon source with Apple squircle framing enabled", () => {
		const icon = readStitchGramIconSource();
		expect(icon.kind).toBe("png");
		if (icon.kind === "png") {
			expect(icon.applySquircleFrame).toBe(true);
			expect(icon.bytes.byteLength).toBeGreaterThan(1024);
		}
	});

	test("renders fail-closed StitchKit C11 launcher with fixed server entry and launchd parent requirement", () => {
		const source = renderMacosLauncherSource({
			targetExecutable: "/Users/example/.bun/bin/bun",
			fixedArgs: [EXPECTED.serverEntry],
			forwardArgv: false,
			requireLaunchdParent: true,
			workingDirectory: EXPECTED.workingDirectory,
		});
		expect(source).toContain("getppid() != 1");
		expect(source).toContain("posix_spawn");
	});
});

describe("evaluateServiceOwner", () => {
	test("passes for standalone signed service bundle", () => {
		const result = evaluateServiceOwner(healthySnapshot(), EXPECTED);
		expect(result.ok).toBe(true);
		expect(result.failures).toEqual([]);
	});

	test("fails on direct bun launch even when HTTP and CLI are healthy", () => {
		const snapshot = healthySnapshot();
		snapshot.plist!.ProgramArguments = ["/Users/example/.bun/bin/bun", EXPECTED.serverEntry];
		delete snapshot.plist!.AssociatedBundleIdentifiers;
		snapshot.process.launchd = {
			loaded: true,
			state: "running",
			pid: 9999,
			program: "/Users/example/.bun/bin/bun",
		};
		snapshot.process.listeners = [{ pid: 9999, command: "bun", address: "127.0.0.1:3033" }];
		snapshot.process.serverPids = [9999];
		snapshot.process.sqlitePids = [9999];
		snapshot.process.mainPpid = 1;
		snapshot.process.listenerPpid = 1;
		snapshot.process.subtree = {
			status: "misattributed",
			rootPid: 9999,
			expectedBundlePath: EXPECTED.appPath,
			checked: [
				{
					status: "misattributed",
					pid: 9999,
					responsiblePid: 9999,
					responsiblePath: "/Users/example/.bun/bin/bun",
					expectedBundlePath: EXPECTED.appPath,
					reason: "bundle-mismatch",
				},
			],
			misattributed: [
				{
					status: "misattributed",
					pid: 9999,
					responsiblePid: 9999,
					responsiblePath: "/Users/example/.bun/bin/bun",
					expectedBundlePath: EXPECTED.appPath,
					reason: "bundle-mismatch",
				},
			],
			unavailable: [],
			gonePids: [],
		};
		snapshot.loginItems!.entries = [
			{
				name: "bun",
				developerName: "Jarred Sumner",
				teamIdentifier: "7FRXF46ZSN",
				disposition: "[enabled, allowed, not notified] (0x3)",
				enabled: true,
				identifier: EXPECTED.btmIdentifier,
				url: `${loginItemsHome}/Library/LaunchAgents/com.stitchgram.service.plist`,
				executablePath: `${loginItemsHome}/.bun/bin/bun`,
				normalizedExecutablePath: "/Users/example/.bun/bin/bun",
				assocBundleIds: [],
				parentIdentifier: "Jarred Sumner",
				generation: 12,
			},
		];

		const result = evaluateServiceOwner(snapshot, EXPECTED);
		expect(result.ok).toBe(false);
		expect(result.checks.httpCli.passed).toBe(true);
		expect(result.failures).toContain("plist-direct-interpreter");
		expect(result.failures).toContain("plist-missing-associated-bundle");
		expect(result.failures).toContain("main-process-direct-interpreter");
		expect(result.failures).toContain("listener-responsible-is-interpreter");
		expect(result.failures).toContain("btm-interpreter-entry-active");
	});

	test("fails when legacy DevKit plist, launchd unit, or live BTM entry remains, but ignores deleted Generation 0 tombstone", () => {
		const snapshot = healthySnapshot();
		snapshot.legacyDevkitPlistPresent = true;
		snapshot.legacyDevkitLaunchdLoaded = true;
		snapshot.loginItems!.legacyEntries = [
			{
				name: "StitchDevKit",
				developerName: "Example Developer",
				teamIdentifier: "TEAM123456",
				disposition: "[enabled, allowed, not notified] (0x3)",
				enabled: true,
				identifier: EXPECTED.legacyBtmIdentifier,
				url: `${loginItemsHome}/Library/LaunchAgents/com.stitchdevkit.process.stitchgram.plist`,
				executablePath:
					`${loginItemsHome}/Applications/StitchDevKit.app/Contents/MacOS/stitchdevkit-launcher`,
				normalizedExecutablePath:
					"/Users/example/Applications/StitchDevKit.app/Contents/MacOS/stitchdevkit-launcher",
				assocBundleIds: ["com.stitchdevkit.agent"],
				parentIdentifier: "2.com.stitchdevkit.agent",
				generation: 4,
			},
		];
		const activeResult = evaluateServiceOwner(snapshot, EXPECTED);
		expect(activeResult.ok).toBe(false);
		expect(activeResult.failures).toContain("legacy-devkit-plist-present");
		expect(activeResult.failures).toContain("legacy-devkit-launchd-loaded");
		expect(activeResult.failures).toContain("btm-legacy-devkit-entry-active");

		snapshot.legacyDevkitPlistPresent = false;
		snapshot.legacyDevkitLaunchdLoaded = false;
		snapshot.loginItems!.legacyEntries[0]!.generation = 0;
		expect(evaluateServiceOwner(snapshot, EXPECTED).ok).toBe(true);
	});

	test("a check without the login items says so and does not fail for them", () => {
		const snapshot = healthySnapshot();
		snapshot.loginItems = null;
		const result = evaluateServiceOwner(snapshot, EXPECTED);
		expect(result.failures).toEqual([]);
		expect(result.checks.btm).toMatchObject({ checked: false, passed: null });
		snapshot.loginItems = { entries: [], legacyEntries: [] };
		expect(evaluateServiceOwner(snapshot, EXPECTED).failures).toEqual(["btm-signed-entry-missing"]);
	});

	test("fails on duplicate listener, duplicate sqlite owner, or Spotlight bundle duplicate", () => {
		const snapshot = healthySnapshot();
		snapshot.process.listeners.push({ pid: 51003, command: "bun", address: "127.0.0.1:3033" });
		snapshot.process.sqlitePids = [51002, 51003];
		snapshot.bundle!.spotlightBundlePaths = [
			EXPECTED.appPath,
			"/Users/example/tmp/Candidate.app",
		];
		const result = evaluateServiceOwner(snapshot, EXPECTED);
		expect(result.ok).toBe(false);
		expect(result.failures).toContain("listener-duplicate");
		expect(result.failures).toContain("sqlite-owner-duplicate");
		expect(result.failures).toContain("bundle-spotlight-duplicate");
	});

	test("parses sfltool dumpbtm entries cleanly", () => {
		const dump = `
 #42:
                 UUID: 11111111-1111-1111-1111-111111111111
                 Name: StitchGram
       Developer Name: Example Developer
      Team Identifier: TEAM123456
          Disposition: [enabled, allowed, not notified] (0x3)
           Identifier: 8.com.stitchgram.service
                  URL: ${loginItemsHome}/Library/LaunchAgents/com.stitchgram.service.plist
      Executable Path: ${loginItemsHome}/Applications/StitchGram Service.app/Contents/MacOS/stitchgram-launcher
    Assoc. Bundle IDs: [ com.stitchgram.service ]
    Parent Identifier: 2.com.stitchgram.service
           Generation: 3
`;
		const entries = parseBtmEntries(dump, "8.com.stitchgram.service", "/Users/example");
		expect(entries).toHaveLength(1);
		expect(entries[0]?.parentIdentifier).toBe("2.com.stitchgram.service");
		expect(entries[0]?.generation).toBe(3);
	});
});

if (process.platform === "darwin") {
	describe("compiled StitchKit launcher smoke", () => {
		test("refuses direct non-launchd invocation with EX_CONFIG (78)", async () => {
			const work = mkdtempSync(join(tmpdir(), "stitchgram-sk-launcher-"));
			try {
				const outBin = join(work, "stitchgram-launcher");
				await compileMacosLauncher({
					outputPath: outBin,
					config: {
						targetExecutable: "/usr/bin/true",
						fixedArgs: [],
						forwardArgv: false,
						requireLaunchdParent: true,
					},
				});
				const res = Bun.spawnSync([outBin], { stderr: "pipe" });
				expect(res.exitCode).toBe(LAUNCHER_EXIT_NOT_LAUNCHD);
			} finally {
				rmSync(work, { recursive: true, force: true });
			}
		});
	});
}
