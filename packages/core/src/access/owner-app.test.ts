import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { executableOf } from "../activity/process-darwin";
import { APP } from "../macos/app/identity";
import { appRequirement, expectedTeam, onceKnown, runsInstalledApp, type TeamSources } from "./owner-app";

const mac = process.platform === "darwin";
const OTHER_TEAM = "ABCDE12345";
// Bare files, not bundles: macOS shows the user a "damaged" alert for an unsealed .app.
const folder = realpathSync(mkdtempSync(join(tmpdir(), "stitchgram-owner-app-")));
afterAll(() => rmSync(folder, { recursive: true }));

/** Runs the file at the app's path and asks whether it is the app of this team. */
async function ask(path: string, team: string): Promise<boolean> {
	const child = Bun.spawn([path, "30"]);
	try {
		expect(executableOf(child.pid)).toBe(path);
		expect(await runsInstalledApp(child.pid, join(folder, "elsewhere"), async () => team)).toBe(false);
		return await runsInstalledApp(child.pid, path, async () => team);
	} finally {
		child.kill();
		await child.exited;
	}
}
const refused = { code: "OWNER_APP_REQUIRED", message: expect.stringContaining("not signed by the same developer") };

test.if(mac)("a program at the app's path without the app's signature is refused", async () => {
	const path = join(folder, "StitchGram");
	copyFileSync("/bin/sleep", path);
	await expect(ask(path, OTHER_TEAM)).rejects.toMatchObject(refused);
});

/** Signs with a Developer ID of this Mac. Without one, or when the keychain wants to ask the user, there is no file. */
const signed = mac ? await (async () => {
	const found = Bun.spawnSync(["/usr/bin/security", "find-identity", "-v", "-p", "codesigning"]).stdout.toString();
	const [, identity, team] = /([0-9A-F]{40}) "Developer ID Application: .+ \(([A-Z0-9]{10})\)"/.exec(found) ?? [];
	if (!identity || !team) return null;
	const path = join(folder, "Signed");
	copyFileSync("/bin/sleep", path);
	const run = Bun.spawn(["/usr/bin/codesign", "--force", "--timestamp=none", "--identifier", APP.bundleId, "--sign", identity, path], {
		stdout: "ignore", stderr: "ignore", timeout: 10_000,
	});
	return (await run.exited) === 0 ? { path, team } : null;
})() : null;

test.if(signed !== null)("the app of the same developer is accepted, and the app of another one is refused", async () => {
	if (!signed) return;
	expect(await ask(signed.path, signed.team)).toBe(true);
	await expect(ask(signed.path, OTHER_TEAM)).rejects.toMatchObject(refused);
});

const installed = join(homedir(), "Applications", `${APP.name}.app`);
test.if(mac && existsSync(installed))("the installed app meets the requirement of its own developer only", () => {
	const details = Bun.spawnSync(["/usr/bin/codesign", "-dvvv", installed]).stderr.toString();
	const own = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details)?.[1] ?? "";
	const meets = (team: string) =>
		Bun.spawnSync(["/usr/bin/codesign", "--verify", `-R=${appRequirement(team)}`, installed]).exitCode === 0;
	expect([meets(own), meets(OTHER_TEAM)]).toEqual([true, false]);
});

test("the expected developer comes from the program, and in a checkout from the launcher", async () => {
	const sources = (program: string | null, launcher: string | null): TeamSources => ({ program: async () => program, launcher: async () => launcher });
	const both = sources("PROGRAM123", "LAUNCHER12");
	expect([await expectedTeam(true, both), await expectedTeam(false, both)]).toEqual(["PROGRAM123", "LAUNCHER12"]);
	// codesign writes "not set" for an ad-hoc signature.
	for (const team of [null, "not set", "", `X" or anchor apple`]) {
		await expect(expectedTeam(true, sources(team, "LAUNCHER12"))).rejects.toMatchObject({ code: "OWNER_APP_REQUIRED", message: expect.stringContaining("no Developer ID signature") });
		await expect(expectedTeam(false, sources("PROGRAM123", team))).rejects.toMatchObject({ code: "OWNER_APP_REQUIRED", message: expect.stringContaining("no signed launcher") });
	}
	const missing = { ...both, launcher: async () => { throw new Error("no bundle"); } };
	await expect(expectedTeam(false, missing)).rejects.toMatchObject({ code: "OWNER_APP_REQUIRED", cause: { message: "no bundle" } });
	expect(() => appRequirement(`X" or anchor apple`)).toThrow();
});

test("the developer is read once, and a failure is read again", async () => {
	let reads = 0;
	const team = onceKnown(async () => {
		reads += 1;
		if (reads === 1) throw new Error("not yet");
		return OTHER_TEAM;
	});
	await expect(team()).rejects.toThrow("not yet");
	expect(await Promise.all([team(), team()])).toEqual([OTHER_TEAM, OTHER_TEAM]);
	expect([await team(), reads]).toEqual([OTHER_TEAM, 2]);
});
