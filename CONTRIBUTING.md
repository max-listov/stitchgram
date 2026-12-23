# Contributing

Thank you for the help. For a larger change, open an issue first, so we agree on the idea before you write code.

1. Install the version of Bun from [package.json](package.json) and run `bun install --frozen-lockfile`.
2. Make the change with a test for the allowed and for the refused case.
3. Run `bun run gate`. If you changed the Mac app, also run `bun run app:check`.
4. Open a pull request that says what changes for the user.

You need no Telegram account: all tests use invented data. Never add a session, a key, a real message or a real person's name.

[CLAUDE.md](CLAUDE.md) has the rules of the code for people and agents. The [development guide](docs/guide/development.md) explains the checks, the installer and the releases. `.passport.json` and `.devkit/` configure StitchDevKit, which runs the checks.

By contributing you agree that your work has the [MIT license](LICENSE) of this project.
