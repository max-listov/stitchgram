import { join } from "node:path";
import { repositoryRoot } from "../src/core/paths";
import { buildApp, packApp } from "../src/macos/app/build";
import { compileCli } from "./compile-cli";

/** `--with-app` puts the signed macOS app inside the CLI. The CLI is complete without it. */
const withApp = process.argv.includes("--with-app");
if (withApp) await buildApp();
const outfile = join(repositoryRoot, "dist", "stitchgram");
await compileCli({ outfile, ...(withApp ? { app: await packApp() } : {}) });
console.log(outfile);
