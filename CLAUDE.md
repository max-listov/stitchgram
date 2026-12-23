# StitchGram

## Source and documentation

Keep the entire repository in English. It contains the product code, tests, examples and user-facing documentation. Keep internal planning, work logs, research, credentials, account data and acceptance artifacts outside the deliverable tree. Do not create a backlog here.

Read the [vision](docs/VISION.md) and [runtime contract](docs/architecture/stitchkit-foundation.md) before changing service boundaries. Update affected documentation and executable examples with each behavior change.

## Implementation

- Use Bun for installation, scripts, tests, builds and TypeScript execution. Keep workspace dependencies in the owning package.
- Define account operations in [the shared contract](packages/shared/src/contract.ts) and bot tests in [the scoped contracts](packages/shared/src/testing.ts). Use named Zod input and output schemas. Check every caller before changing a contract. Replace names throughout without aliases.
- Keep the [SDK](docs/architecture/sdk.md) free of service and platform imports. Cover public types with positive and negative cases in the installed [consumer probe](packages/shared/scripts/sdk-consumer-probe.ts).
- Keep Telegram adapter and domain logic in `packages/core/src`. The HTTP and MCP adapters dispatch to the same services. A remote command uses a private named profile and never opens a Telegram session. Only `setup`, `login`, `logout` and `serve` own one.
- The [archive library](packages/core/src/index.ts) must remain importable without account configuration, filesystem writes or network connections. Keep caller-specific interfaces, channel lists, content, editorial rules and dataset defaults out of the library.
- Require explicit peers and absolute external data paths. Use the [path guard](packages/core/src/core/paths.ts), including its symlink checks. Preserve [archive](docs/architecture/channel-archive.md) checkpoints and the distinction between unavailable media and verified originals.

## Runtime safety

One managed service owns the session. Check the listener and process owner before a manual start or restart. Sign in to an existing account only with the service stopped, which `login` does itself. A new account has a session that nothing uses yet, so the service can work. Preserve local configuration, sessions, operator keys, profiles, grants and event state.

Authorize operations on the server. Keep account and scoped test access separate. Do not relax recipient checks, confirmations, grant limits or callback fingerprints. Keep credentials out of terminal output and logs. Preserve uncertain outcomes and require reconciliation before repeating an external effect.

## Checks

Run these from the repository root. Use the package scripts for isolated installation and transport checks.

```sh
bun install --frozen-lockfile
bun run check
bun run test
bun run --cwd packages/core check:install
bun run --cwd packages/core check:transports
bun run sdk:verify
```

Exercise both allowed and denied paths. Use fixtures for writes. The live foundation probe requires explicit authority, an existing external archive and an authenticated running service. See [verification](docs/architecture/stitchkit-foundation.md#verification) for its inputs.

For dependency changes, use the [workspace upgrade sequence](docs/guide/development.md#updating-dependencies). Run `bun run devkit:verify` to cover quality checks and the full gate. Keep development tooling outside the runtime dependency graph.
