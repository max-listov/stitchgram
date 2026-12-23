import { homedir } from "node:os";
import { join } from "node:path";
import { accountName } from "@stitchgram/shared";
import { createCliProfileStore } from "stitchkit/cli";
import { z } from "zod";
export const profileSchema = z.strictObject({
	url: z.url(),
	token: z.string(),
	timeoutMs: z.number().int().positive().default(30_000),
	/** The account of every call with this profile. Without it, the main one. */
	account: accountName.optional(),
});
export const cliGlobals = z.object({
	profile: z.string().optional(),
	timeoutMs: z.number().int().positive().optional(),
	account: accountName.optional(),
});
export function profileStore(
	directory = join(homedir(), ".config/stitchgram/profiles"),
) {
	return createCliProfileStore({
		directory,
		schema: profileSchema,
		createHint: (name) =>
			`stitchgram configure --name ${name} --file <private-profile.json>`,
	});
}
export const configureInput = z.strictObject({
	name: z.string().min(1),
	file: z.string().min(1),
});
export const configureOutput = z.object({
	profile: z.string(),
	path: z.string(),
});
