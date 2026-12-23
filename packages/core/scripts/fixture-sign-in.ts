#!/usr/bin/env bun
/**
 * Plays `stitchgram setup --screen app` and `stitchgram login --screen app` for the development app and
 * its checks. The questions and their order come from the real setup. Telegram and the service are invented.
 * The code 00000 and the password "wrong" are refused. A scan of the QR code happens by itself.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profileStore } from "../src/cli/profile";
import { accountSessions } from "../src/core/session";
import type { ServiceManager } from "../src/host/manager";
import { appConversation, cancelled } from "../src/operator/conversation";
import { login, setup } from "../src/operator/setup";
import type { SignInOptions, SignInResult } from "../src/operator/sign-in";
import { untilAborted } from "../src/telegram/client";

const { STITCHGRAM_PROFILES: profiles, FIXTURE_URL: url, FIXTURE_TOKEN: token } = process.env;
const pace = Number(process.env.FIXTURE_PACE ?? 1_000);
if (!profiles || !url || !token) throw new Error("Run this program through: bun run app:dev --sign-in");
const ended = new AbortController();
const root = mkdtempSync(join(tmpdir(), "stitchgram-sign-in-"));
const wait = (steps: number) => untilAborted(Bun.sleep(steps * pace), ended.signal);

async function signIn({ keys, person, onKeysAccepted }: SignInOptions): Promise<SignInResult> {
	await wait(1);
	if (/^0+$/.test(keys.apiHash)) return { keysRefused: true };
	if (await person.ask({ ask: "method" })) {
		await wait(1);
		await onKeysAccepted();
		while ((await person.ask({ ask: "code", inApp: true })) === "00000") {
			await wait(1);
			person.show({ show: "mistake", about: "code" });
		}
	} else {
		await onKeysAccepted();
		for (let turn = 0; turn < 2; turn++) {
			person.show({ show: "qr", url: `tg://login?token=${Buffer.from(`This is an invented code ${turn}`).toString("base64url")}` });
			await untilAborted(Bun.sleep(8_000), ended.signal);
		}
	}
	person.show({ show: "scanned" });
	await wait(1);
	while ((await person.ask({ ask: "password", hint: "the usual one" })) === "wrong") {
		await wait(1);
		person.show({ show: "mistake", about: "password" });
	}
	await wait(1);
	return { keysRefused: false, name: "Emma Miller (@emmamiller_demo)" };
}

let running = false;
const manager: ServiceManager = {
	async install() {
		await Bun.sleep(2 * pace);
		running = true;
		profileStore(profiles).write("local", { url, token, timeoutMs: 30_000 });
		return { action: "installed" };
	},
	restart: async () => ({}), stop: async () => ({}), uninstall: async () => ({}),
	status: async () => ({ installed: running, running, startsAtBoot: true }),
};

const person = appConversation(process.stdin, (line) => process.stdout.write(line), () => ended.abort(cancelled()));
const installation = { root, sessions: accountSessions(root, "linux"), person, manager, signIn, signal: ended.signal, ready: async () => false };
try {
	await (process.argv[2] === "login" ? login(installation) : setup(installation));
} catch (error) {
	person.show({ show: "failed", code: "FIXTURE", message: error instanceof Error ? error.message : String(error), hint: null });
	process.exitCode = 1;
} finally {
	rmSync(root, { recursive: true, force: true });
}
process.exit();
