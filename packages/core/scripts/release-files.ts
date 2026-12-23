import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { InstallableReleaseDeclaration } from "stitchdevkit/release/installable";
import { repositoryRoot } from "../src/core/paths";
import type { CliTarget } from "./compile-cli";

export const releaseFolder = join(repositoryRoot, "dist", "release");
/** The name starts like a program, so a folder for one computer may leave it out. */
export const LICENSES = "stitchgram-licenses.txt";
export const systems: readonly CliTarget[] = [
	{ platform: "darwin", architecture: "arm64" }, { platform: "darwin", architecture: "x64" },
	{ platform: "linux", architecture: "arm64" }, { platform: "linux", architecture: "x64" },
];
export const programName = ({ platform, architecture }: CliTarget) => `stitchgram-${platform}-${architecture}`;

/** What the manifest says about the files of a built folder. A release for everyone has all the programs. */
export function releaseAssets(folder: string, complete: boolean): InstallableReleaseDeclaration["assets"] {
	const files = readdirSync(folder);
	const programs = systems.filter((target) => files.includes(programName(target)));
	if (programs.length === 0 || (complete && programs.length < systems.length))
		throw new Error(`${folder} has ${programs.length} of ${systems.length} programs. Run build:release first.`);
	return [
		...programs.map((target) => ({ name: programName(target), platform: target.platform, arch: target.architecture, kind: "program" })),
		{ name: LICENSES, platform: "any", arch: "any", kind: "licenses" },
	];
}
