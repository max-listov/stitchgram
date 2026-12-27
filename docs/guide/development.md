---
title: Development
description: Run the checks, try a local SDK build and update the dependencies.
status: active
created: 2026-12-22 17:11 +04:00
updated: 2026-12-26 20:23 +04:00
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

`bun run gate` runs DevKit quality checks and the full sequence above. The quality checks refuse code that is not formatted or breaks a lint rule: `bunx biome check --write .` formats the tree and applies the safe fixes. `bun run sdk:pack` writes a verified archive of the SDK to `dist/sdk/` and prints its SHA-256.

For [local SDK development](../architecture/sdk.md#try-a-local-build), run `bun run dev:sdk` and check freshness and integrity with `bun run dev:sdk:status`.

## Try the sign-in and the installer

`bun run app:dev -- --sign-in` opens the development app with an invented sign-in. The code `00000` and the password `wrong` are refused, and every other value is accepted. The app starts the program named in `STITCHGRAM_PROGRAM`, or the installed one when the variable is empty.

`bun run build:release` builds the files of a release in `dist/release/`: a program for each platform, the [SDK](../architecture/sdk.md), the install script, and `stitchgram-licenses.txt`. It stops when npm already has this version of the SDK with other contents, and when a new SDK is built with an unpublished StitchKit. Add `-- --only darwin-arm64` to build for one platform, and `-- --app <archive>` to take a signed app from another Mac. It needs a Mac with Swift and a Developer ID identity. It publishes nothing, and it stops when a file contains a path of this computer.

`bun run seal:release` then writes `manifest.json`, `SHA256SUMS` and its signature. It compiles nothing, so no compiler runs beside the key. The Ed25519 key comes from `STITCHGRAM_RELEASE_SIGNING_KEY`, or from the file named in `STITCHGRAM_RELEASE_KEY`. Its public half is in [product.ts](../../packages/shared/src/product.ts), and any other key is refused. `devkit installable` of StitchDevKit writes the install script from [installer.ts](../../packages/core/scripts/installer.ts), the manifest and the checksums, and signs them. Its `verify` command checks a finished folder.

After the script puts a new program in place, it runs `stitchgram settle`. This hidden [command](../../packages/core/src/operator/settle.ts) brings the service and the app to the version of the program and starts nothing that you stopped. When it fails, the script puts the previous program back. After a change here, prove the installation, the update and the return with two builds:

```sh
cd packages/core
bunx devkit installable prove --product scripts/installer.ts --folder <new build> --older <old build>
```

To try the script before a release, install [from that folder](service.md#install-from-another-program). To try the download, serve the folder in a second terminal and set the address. Only `https` and the loopback address are accepted.

```sh
python3 -m http.server 8931 --bind 127.0.0.1 --directory dist/release
STITCHGRAM_RELEASE=http://127.0.0.1:8931 sh dist/release/install.sh
```

## How a release is made

On a Mac with Apple silicon, Xcode 27 and the Developer ID identity, commit the new version, push `main` and run:

```sh
bun packages/core/scripts/release.ts            # publishes the version of version.ts
bun packages/core/scripts/release.ts --trial    # everything except the publication
```

The [script](../../packages/core/scripts/release.ts) checks, builds and signs the app on this Mac, in a clean copy of the commit. It puts the archive in a draft on GitHub, writes the SHA-256 of the archive into the tag `v<version>` and pushes the tag. Then it follows the [release workflow](../../.github/workflows/release.yml) and repeats a job when GitHub has no machine for it.

When the release is signed, the script downloads it and starts the program with a temporary home folder. The workflow publishes only after that. If the program does not start, the script cancels the workflow.

The app is built here because only the app needs Xcode 27, and GitHub often has no free Mac with Apple silicon. Everything else runs on Macs with Intel processors and on Linux.

1. The tag must equal [version.ts](../../packages/core/src/core/version.ts), and the full check must pass. The tag names the app, and an archive with another checksum stops the release. A tag cannot be moved or deleted, so a release that fails gets the next version.
2. A Mac checks the version and the signature of the app, builds and signs the programs, and Apple notarizes all of them.
3. A separate job without a build signs the checksums. Only this job has the key of the releases.
4. The signed files are installed on clean systems: a Mac with an Intel processor, and Linux on x64 and arm64. On the Mac, launchd also starts the program through the app of the service. On Linux, the service also gets [its own user](service.md#give-the-service-its-own-user-on-linux).
5. The release is published.
6. The SDK of the release goes to npm, if its version is new.

A clean Mac with Apple silicon also installs the files. The publication does not wait for it, because this machine can be missing for a long time.

| Environment | Secret | Content |
| --- | --- | --- |
| `release` | `STITCHGRAM_RELEASE_SIGNING_KEY` | The Ed25519 key of the releases (PEM) |
| `release` | `STITCHGRAM_RELEASE_PREVIOUS_KEY` | The previous key, only while the key changes |
| `release-build` | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | The Developer ID Application identity as a base64 `.p12` file, and its password |
| `release-build` | `APPLE_NOTARY_KEY`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER` | The App Store Connect key for the notary service |

Keep each secret in its environment and not in the repository, and allow only `main` and tags `v*` in both environments. Otherwise a workflow of any branch could read the secret.

### Publish the SDK to npm

The last step of the workflow publishes [the signed archive of the release](../../packages/core/scripts/publish-sdk.ts) as `@stitchgram/sdk`. A version that npm already has with the same contents is skipped. After a change of the SDK or its README, raise `sdk.version` in the [shared manifest](../../packages/shared/package.json).

There is no npm token. The package on npm trusts the repository, the workflow `release.yml` and the environment `npm`, which accepts only tags `v*`. The variable `NPM_SDK` switches the step off when it is not `true`.

### Change the key

**To change the key of the releases,** name both public keys in `product.ts` and sign one release with both. Then remove the previous one. A reader that knows only one of them accepts the release in between.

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
