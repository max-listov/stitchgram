---
title: Development
description: Run the checks, try a local SDK build and update the dependencies.
status: active
created: 2026-12-22 17:11 +04:00
updated: 2026-12-23 09:28 +04:00
type: guide
---

# Development

These checks exercise TypeScript, tests, an isolated installation and the remote interfaces with fixtures.

```sh
bun run check
bun run test
bun run --cwd packages/core check:install
bun run --cwd packages/core check:transports
bun run sdk:verify
bun run app:check   # macOS only
```

`bun run gate` runs DevKit quality checks and the full sequence above. `bun run sdk:pack` writes a verified archive of the SDK and its checksum to `dist/sdk/`.

For [local SDK development](../architecture/sdk.md#try-a-local-build), run `bun run dev:sdk` and check freshness and integrity with `bun run dev:sdk:status`.

## Try the sign-in and the installer

`bun run app:dev -- --sign-in` opens the development app with an invented sign-in. The code `00000` and the password `wrong` are refused, and every other value is accepted. The app starts the program named in `STITCHGRAM_PROGRAM`, or the installed one when the variable is empty.

`bun run build:release` builds the files of a release in `dist/release/`: a program for each platform, the [SDK](../architecture/sdk.md), the [install script](../../scripts/install.sh), and `stitchgram-licenses.txt`. It stops when npm already has this version of the SDK with other contents. Add `-- --only darwin-arm64` to build for one platform. It needs a Mac with Swift and a Developer ID identity. It publishes nothing, and it stops when a file contains a path of this computer.

`bun run seal:release` then writes `manifest.json`, `SHA256SUMS` and its signature. It compiles nothing, so no compiler runs beside the key. The Ed25519 key comes from `STITCHGRAM_RELEASE_SIGNING_KEY`, or from the file named in `STITCHGRAM_RELEASE_KEY`. Its public half is in [product.ts](../../packages/shared/src/product.ts) and in the script, and any other key is refused. `devkit installable` of StitchDevKit writes and signs the manifest and the checksums, and its `verify` command checks a finished folder. After a change of the script, run `devkit installable prove` in a container without a network: it starts the script for real.

To try the script before a release, install [from that folder](service.md#install-from-another-program). To try the download, serve the folder in a second terminal and set the address. Only `https` and the loopback address are accepted.

```sh
python3 -m http.server 8931 --bind 127.0.0.1 --directory dist/release
STITCHGRAM_RELEASE=http://127.0.0.1:8931 sh scripts/install.sh
```

## How a release is made

A tag `v<version>` starts the [release workflow](../../.github/workflows/release.yml).

1. The tag must equal [version.ts](../../packages/core/src/core/version.ts), and the full check must pass.
2. A Mac builds the programs and the app, signs them, and Apple notarizes them.
3. A separate job without a build signs the checksums. Only this job has the key of the releases.
4. The signed files are installed on four clean systems.
5. The release is published.
6. The SDK of the release goes to npm, if this step is switched on.

Started by hand, the workflow does the first four steps and publishes nothing.

| Environment | Secret | Content |
| --- | --- | --- |
| `release` | `STITCHGRAM_RELEASE_SIGNING_KEY` | The Ed25519 key of the releases (PEM) |
| `release` | `STITCHGRAM_RELEASE_PREVIOUS_KEY` | The previous key, only while the key changes |
| `release-build` | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | The Developer ID Application identity as a base64 `.p12` file, and its password |
| `release-build` | `APPLE_NOTARY_KEY`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER` | The App Store Connect key for the notary service |

Keep each secret in its environment and not in the repository, and allow only `main` and tags `v*` in both environments. Otherwise a workflow of any branch could read the secret.

### Publish the SDK to npm

npm trusts the workflow itself, so there is no npm token in the repository. The owner of the npm organization prepares this once:

1. Create the organization `stitchgram` on npm.
2. Publish the first version by hand from the archive of a release: `npm publish stitchgram-sdk-<version>.tgz`.
3. In the settings of the package, add a trusted publisher: repository `max-listov/stitchgram`, workflow `release.yml`, environment `npm`, with the action `npm publish` allowed.
4. In the GitHub repository, create the environment `npm` for tags `v*`, and set the variable `NPM_SDK` to `true`.

After that, each release publishes [its own signed archive](../../packages/core/scripts/publish-sdk.ts). A version that npm already has with the same contents is skipped.

### Change the key

**To change the key of the releases,** name both public keys in `product.ts`, put the new one into `install.sh` and sign one release with both. Then remove the previous one. A reader that knows only one of them accepts the release in between.

## Updating dependencies

Use the local DevKit from the locked install. Preview the plan for the root and both workspaces, apply it, then verify the result.

```sh
bun run devkit:deps --dry-run --json
bun run devkit:deps --json
bun update --recursive
bun install --frozen-lockfile
bun run devkit:verify
bun run devkit:doctor
```

DevKit checks the direct dependencies. Review any held versions or skipped entries before running the recursive Bun update, which also refreshes transitive packages within their allowed ranges. The internal workspace link stays local. A Teleproto upgrade also requires checking the pre-dispatch refusal in [effect.ts](../../packages/core/src/telegram/effect.ts). The [SDK compatibility ranges](../architecture/sdk.md) are maintained separately from build dependencies.

Read the [project goals](../VISION.md), [account contract](../../packages/shared/src/contract.ts) and [bot test contracts](../../packages/shared/src/testing.ts) for the supported operations and data boundaries.
