import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runNativeCommand } from "stitchkit/process";
import { z } from "zod";

/** The App Store Connect key that Apple's notary service accepts. */
export interface NotaryKey { file: string; id: string; issuer: string }

/** All three values or none. Without them the build is for a trial on this computer. */
export function notaryKey(env: Record<string, string | undefined> = process.env): NotaryKey | null {
	const { STITCHGRAM_NOTARY_KEY: file, STITCHGRAM_NOTARY_KEY_ID: id, STITCHGRAM_NOTARY_ISSUER: issuer } = env;
	if (!file && !id && !issuer) return null;
	if (!file || !id || !issuer) throw new Error("Notarization needs STITCHGRAM_NOTARY_KEY, STITCHGRAM_NOTARY_KEY_ID and STITCHGRAM_NOTARY_ISSUER together.");
	return { file, id, issuer };
}

const answer = z.object({ id: z.string(), status: z.string() });
/** notarytool ends with code 0 also after a refusal, so only its answer counts. */
export function requireAccepted(name: string, output: string): void {
	const { id, status } = answer.parse(JSON.parse(output));
	if (status !== "Accepted") throw new Error(`Apple did not accept ${name}: ${status}. Its log: xcrun notarytool log ${id}`);
}

export async function appleTool(executable: string, args: string[], timeoutMs = 120_000): Promise<string> {
	const result = await runNativeCommand({
		executable, args, envPolicy: "ambient", ownerLoss: "terminate", timeoutMs, capture: true, maxOutputBytes: 1024 * 1024,
	});
	const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
	if (result.exitCode !== 0) throw new Error(`${executable} ${args[0]} failed: ${text(result.stderr) || text(result.stdout)}`);
	return text(result.stdout);
}

/** Sends a signed app or program to Apple. An app also gets the answer attached, so it opens without a network. */
export async function notarize(path: string, key: NotaryKey): Promise<void> {
	const work = mkdtempSync(join(tmpdir(), "stitchgram-notary-"));
	try {
		const archive = join(work, `${basename(path)}.zip`);
		await appleTool("/usr/bin/ditto", ["-c", "-k", "--keepParent", path, archive]);
		const output = await appleTool("/usr/bin/xcrun", [
			"notarytool", "submit", archive, "--key", key.file, "--key-id", key.id, "--issuer", key.issuer,
			"--wait", "--timeout", "30m", "--output-format", "json",
		], 35 * 60_000);
		requireAccepted(basename(path), output);
		if (!path.endsWith(".app")) return;
		await appleTool("/usr/bin/xcrun", ["stapler", "staple", path]);
		await appleTool("/usr/bin/xcrun", ["stapler", "validate", path]);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
