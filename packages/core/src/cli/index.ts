#!/usr/bin/env bun
import { readFile } from "node:fs/promises";
import { createCli, defineCliCommand } from "stitchkit/cli";
import { bootstrapPackageProcess } from "stitchkit/process/bootstrap";
import { createAuthHook } from "stitchkit/server";
import { z } from "zod";
import { stitchGramVersion } from "../core/version";
import { appCommands } from "./app";
import {
	cliGlobals,
	configureInput,
	configureOutput,
	profileSchema,
	profileStore,
} from "./profile";
import { commandSettings } from "./present";
import { remoteSurface } from "./remote";
import { serviceCommands } from "./service";
import { statusCommand } from "./status";

async function main() {
	const store = profileStore();
	/** The service checks the key. The CLI only needs a selected profile. */
	const principal = z.object({ profile: z.string() });
	const authorize = createAuthHook({
		resolve: async () => null,
		resolveFromContext: (ctx) => {
			const result = principal.safeParse(ctx.principal);
			return result.success ? result.data : null;
		},
		rules: { account: "authenticated", telegram: "authenticated", test: "authenticated", chats: "authenticated" },
	});
	const cancelled = new AbortController();
	process.once("SIGINT", () => cancelled.abort());
	process.once("SIGTERM", () => cancelled.abort());
	await createCli({
		name: "stitchgram",
		version: stitchGramVersion,
		...remoteSurface(store),
		globalOptions: cliGlobals,
		context: (identity) => ({ principal: identity }),
		access: { gate: { beforeHandle: authorize } },
		signal: cancelled.signal,
		commandSettings,
		commands: [
			...serviceCommands,
			statusCommand,
			defineCliCommand({
				name: "configure",
				description: "Write a private named HTTP profile (0600).",
				input: configureInput,
				output: configureOutput,
				async handler({ input }) {
					const value = profileSchema.parse(
						JSON.parse(await readFile(input.file, "utf8")),
					);
					return { profile: input.name, path: store.write(input.name, value) };
				},
			}),
			...appCommands,
		],
	});
}

// The compiled CLI also serves the guard process of the system commands that it starts.
if (!bootstrapPackageProcess()) await main();
