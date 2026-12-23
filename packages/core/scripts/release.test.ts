import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refuseBuildPath } from "./build-path";
import { compileCli } from "./compile-cli";
import { releaseLicenses } from "./licenses";
import { notaryKey, requireAccepted } from "./notarize";
import { LICENSES, programName, releaseAssets, systems } from "./release-files";

const root = mkdtempSync(join(tmpdir(), "stitchgram-release-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = (name: string) => {
	const path = join(root, name);
	mkdirSync(path, { recursive: true });
	return path;
};

test("the program does not name the computer of the build, and its licenses are complete", async () => {
	const outfile = join(folder("program"), "stitchgram");
	const inputs = await compileCli({ outfile });
	expect(() => refuseBuildPath(outfile)).not.toThrow();
	const text = releaseLicenses(inputs);
	for (const name of ["StitchGram (MIT)", "teleproto ", "imurmurhash ", "big-integer ", "@lobehub/icons-static-svg ", `Bun ${Bun.version}`, "JavaScriptCore"])
		expect(text).toContain(name);
}, 60_000);

test("a path of the build is found in both encodings, in a program and deep in an app", () => {
	const secret = "/srv/fixture-builder/work";
	for (const encoding of ["utf8", "utf16le"] as const) {
		const app = folder(`${encoding}.app/Contents/MacOS`);
		const program = join(app, "program");
		writeFileSync(program, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`x${secret}/file.js`, encoding), Buffer.from([0])]));
		expect(() => refuseBuildPath(program, [secret])).toThrow("contains a path of this computer");
		expect(() => refuseBuildPath(join(root, `${encoding}.app`), [secret])).toThrow("contains a path of this computer");
		expect(() => refuseBuildPath(program, ["/srv/someone-else"])).not.toThrow();
	}
});

test("a package without a license text stops the release", () => {
	const silent = folder("node_modules/silent");
	writeFileSync(join(silent, "package.json"), JSON.stringify({ name: "silent", version: "1.0.0", license: "MIT" }));
	expect(() => releaseLicenses([join(silent, "index.js")])).toThrow("silent 1.0.0 has no license text");
	writeFileSync(join(silent, "LICENSE"), "The text of the license");
	expect(releaseLicenses([join(silent, "index.js")])).toContain("The text of the license");
});

test("a refusal of Apple stops the release, although its tool reports success", () => {
	expect(() => requireAccepted("app", JSON.stringify({ id: "1", status: "Accepted" }))).not.toThrow();
	for (const status of ["Invalid", "Rejected", "In Progress"])
		expect(() => requireAccepted("app", JSON.stringify({ id: "1", status }))).toThrow(status);
	expect(() => requireAccepted("app", "{}")).toThrow();
	expect(notaryKey({})).toBeNull();
	expect(() => notaryKey({ STITCHGRAM_NOTARY_KEY: "key.p8" })).toThrow("together");
});

test("a complete release has the programs of every system", () => {
	const set = folder("set");
	expect(() => releaseAssets(set, false)).toThrow("0 of 4");
	const [first, ...others] = systems;
	if (!first) throw new Error("no systems");
	writeFileSync(join(set, programName(first)), "");
	expect(releaseAssets(set, false).map(({ name }) => name)).toEqual([programName(first), LICENSES]);
	expect(() => releaseAssets(set, true)).toThrow("1 of 4");
	for (const target of others) writeFileSync(join(set, programName(target)), "");
	expect(releaseAssets(set, true)).toHaveLength(5);
});
