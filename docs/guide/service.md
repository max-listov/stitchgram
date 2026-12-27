---
title: Install and run the service
description: Install StitchGram, sign in to Telegram, keep the service running on macOS or Linux and give each client its own profile.
status: active
created: 2026-12-22 17:11 +04:00
updated: 2026-12-26 15:13 +04:00
type: guide
---

# Install and run the service

## Install

```sh
curl -fsSL https://github.com/max-listov/stitchgram/releases/latest/download/install.sh | sh
```

The script checks the signature of the release, downloads one file for this computer, compares it with its checksum and puts it in `~/.local/bin/stitchgram`. It needs no root access and no Bun. Then it starts `stitchgram setup`. A damaged or missing file changes nothing.

The same command updates StitchGram. A service that was running continues with the new version. A service that you stopped stays stopped. If the new version does not start, the previous one returns by itself. To go back later without a network, run:

```sh
sh ~/.local/share/stitchgram/program/install.sh --previous
```

The folder `~/.local/share/stitchgram/program` belongs to the installer. It keeps the previous version there.

| Computer | Build |
| --- | --- |
| Mac with Apple silicon | Service, CLI and the [app](../architecture/mac-app.md) |
| Mac with an Intel processor | Service and CLI |
| Linux with glibc, x64 or arm64 | Service and CLI |

### Install from another program

The script also installs from a folder, without a network and without questions. Put the files of a release in one folder: `manifest.json`, `SHA256SUMS`, `SHA256SUMS.sig`, `install.sh` and the program for this computer.

```sh
sh release/install.sh --from release --json
```

| Option | Effect |
| --- | --- |
| `--from <folder>` | Read the release from this folder. Every file of it must be intact. |
| `--version <X.Y.Z>` | Install exactly this version. |
| `--pubkey <file>` | Check the signature with this Ed25519 public key (PEM) instead of the key in the script. |
| `--previous` | Return to the version before this one. A second time goes forward again. |
| `--json` | End with one line: `tool`, `action` (`installed`, `updated`, `returned` or `noop`), `fromVersion` and `toVersion`. |

The signature check uses OpenSSL 3 or Perl, and macOS includes Perl. On a computer with neither the script refuses.

With `--from` or `--json` the script does not start the setup, so run `stitchgram setup` next. The same version changes nothing. An older version and a second installation at the same time are refused. The exit code is 0 when it is done, 1 after an error, 2 when a rule refuses and 3 when the release is missing or does not match. The last line on stderr gives the reason.

`stitchgram status --brief --json` prints one line in every state, also before the setup. `daemonState` is `unconfigured`, `stopped` or `running`. `daemonVersion` is the version of the running process. `ownInstallation` is false when the service of this computer belongs to another installation.

| Field | What it tells |
| --- | --- |
| `build` | `kind` is `release`, or `development` for a build from a working tree. A program also has the `commit` and the time `at` of its build |
| `servers` | The saved profiles: `name`, `url`, and `key`, which is `kept`, `absent` or `unknown`. `selected` marks the one that a command uses when you name none |
| `mcp` | The MCP address of each of those services |
| `problem` | What could not be read, in one sentence. It is absent when all is well |

The command asks only the service of this computer, the exit code is 0 in every state, and the answer contains no key, token or phone number. It does not say whether a service accepts the key.

## Set up

Use an account that you are allowed to operate. **Run only one service for each account on a computer.**

1. Open [my.telegram.org/apps](https://my.telegram.org/apps), sign in and create an app. Any name works. The setup asks for its `api_id` and `api_hash`.
2. Scan the code: on the phone open **Telegram → Settings → Devices → Link Desktop Device**. You can also use a phone number and the code that Telegram sends.
3. Enter the password if the account has two-step verification.

The service then starts, and it starts again after a restart of the computer. On a Mac with Apple silicon the questions appear in the app's window. Use `stitchgram setup --screen terminal` to answer in the terminal. Over SSH the terminal is the default. On a Mac, run `security unlock-keychain` in that SSH session first, because the sign-in is saved in the login keychain. The hash, the code and the password are not shown while you type.

Run `stitchgram setup` again at any time. It asks only for what is missing and repairs the service. The install command does the same with the newest version. If the usual port 3033 is busy, a new setup takes the next free one.

## Manage the service

```sh
stitchgram status              # version, sign-in and service in short
stitchgram service status      # details; or start, stop, restart
stitchgram login               # sign in again, for example after you ended the session on the phone
stitchgram login --name work   # add another account
stitchgram serve               # run in this terminal instead of the background
stitchgram logout --confirm    # end the session at Telegram and delete it here; add --name work for another account
stitchgram rotate_key --confirm # replace the operator key; the previous one stops working at once
stitchgram change_port --port 3040 --confirm # move the service; the previous port comes back if it does not start
stitchgram update --check      # look for a newer release; without --check, install it
stitchgram uninstall           # the session, keys and journal stay; with --signOut the session ends first
```

The [Mac app](../architecture/mac-app.md#manage-the-service) has all of this in **Service**.

`login`, `logout`, `rotate_key` and `change_port` pause the service and start it again, also after a failure. The sign-in of a new account restarts it only at the end. Without the main account the service cannot run, so `logout` of that account also removes the service. The answer names the accounts that are still signed in; sign each one out with `--name`. Run `stitchgram setup` to connect again.

If Telegram does not confirm the end of a session, it stays saved here and the command says so. You can always end a session on the phone: **Telegram → Settings → Devices**.

After `rotate_key` and `change_port` the answer names the profiles of this computer that still have the previous key or port. Other computers and MCP clients need the new one too. If `API_PORT` is set in the environment, change the port there. `update` runs the [installer](#install) that the program carries, with the same signature check. A checkout updates with Git instead. Keys for chats and bots stay valid. An installed program keeps its state in `~/.config/stitchgram/`: configuration in `.env`, the operator key and profiles. All of these files are private. [The session](../architecture/stitchkit-foundation.md#where-the-session-is-kept) is in the login keychain on macOS and in the same folder on Linux.

The setup writes `.env`. Service settings (`log-level`, `api-host`, `api-port`) can be inspected and changed with `stitchgram settings`:

```sh
stitchgram settings
stitchgram settings log-level debug --why "Investigate reconnect"
stitchgram settings log-level --reset --why "Back to normal"
```

The command validates the value, writes `~/.config/stitchgram/settings.json`, logs the change in `~/.local/state/stitchgram/settings-journal.json`, and confirms the change by reading it back through the same service readers. These `.env` lines remain supported when set:

| Setting | Effect |
| --- | --- |
| `API_PORT` | The port, usually 3033 |
| `API_HOST` | The address, usually `127.0.0.1`. Any other address opens the service to other computers and needs `API_AUTH_TOKEN`. |
| `API_AUTH_TOKEN` | [Your own operator key](#profiles) |

**On macOS** launchd runs the program, and the log is `~/.local/state/stitchgram/service.log`. Only you can read it, and it stays below 5 MB. **On Linux** the user's systemd manager runs `~/.config/systemd/user/stitchgram.service`, and the log is in `journalctl --user -u stitchgram`. The setup asks systemd to keep the service after logout. If the system refuses, the setup says so and prints the command.

A computer has one background service. An installation refuses to change the service of another one.

## Give the service its own user on Linux

A program that runs as you can read your files, also the sign-in and the operator key. On Linux the service can run as the system user `stitchgram` instead. Then an agent without administrator rights sees only the address of the service and its own key. It also cannot approve its own requests, because the operator key is out of its reach.

```sh
sudo "$(command -v stitchgram)" separate_user --moveFrom "$USER" --confirm
```

This needs systemd and an [installed](#install) StitchGram. `--moveFrom` takes the account, the keys for chats and bots and the journal along. The service of that user stops, and its files are deleted when the new service answers. If it does not start, the old one continues as before. The operator key is a new one, because programs of that user could have read the previous one. Your other profiles stay where they are. Without `--moveFrom` the new user starts without an account.

From then on you manage the service with `stitchgram-owner`. It takes every command of this guide, runs it as that user and asks for `sudo`:

```sh
stitchgram-owner setup              # sign in, when no account was moved
stitchgram-owner status
stitchgram-owner update
stitchgram-owner issue_key --profile local --name "My agent" --chats "@telegram" --writing ask
```

Give the agent the new key in [a profile](#profiles) of its own. Two limits remain:

- An agent that may use `sudo` gets everything back.
- The service reads and writes files with its own rights. A file to send has to be readable for the user `stitchgram`, and a download has to go into a folder where that user may write.

The home folder of the user is `/var/lib/stitchgram`, and only that user can open it. To remove everything, also the sign-in:

```sh
stitchgram-owner logout --confirm
stitchgram-owner uninstall
sudo loginctl disable-linger stitchgram
sudo systemctl stop "user@$(id -u stitchgram).service"
sudo userdel --remove stitchgram
```

## Run from the source

Use Bun from the repository root. The [package manifest](../../package.json) records its version. On macOS `setup` and `service:install` also need Swift and a `Developer ID Application` identity in the login keychain, which comes with a paid Apple developer account. Without one, use the program of a release.

```sh
bun install --frozen-lockfile
bun run setup
```

**On macOS** a checkout builds the same signed program as a release and installs it to `~/.local/bin/stitchgram`. The program is the service. It keeps its configuration in `~/.config/stitchgram`, so a release and a checkout can replace each other without a new sign-in. After an edit, run `bun run service:install` again. Use `stitchgram` for every command that signs in, signs out or changes the key or the port: `bun run cli` refuses them, because the keychain gives the session only to the program that saved it.

**On Linux** the service runs the sources with Bun, and the checkout keeps its configuration in its own root. The commands of the program run through `bun run cli`, for example `bun run cli login`. To have a `stitchgram` command, run `bun run build:cli && export PATH="$PWD/dist:$PATH"`.

You can prepare `.env` from the [example](../../.env.example) yourself. Building the CLI and reading help require no Telegram credentials.

```sh
bun run start              # run in this terminal
bun run service:install    # build on macOS, install, start and wait until it is ready
bun run service:status     # state, process and log
bun run service:restart    # finish open operations, then start again
bun run service:verify     # check the process, its start at boot, and authorized and refused requests
bun run service:stop
bun run service:uninstall  # configuration, session, profiles and journal stay
```

The list of processes on a Mac shows these names:

| Name | What it is |
| --- | --- |
| `StitchGram` | The optional app |
| `stitchgram-launcher` | Starts the service for launchd and gives it its name and icon in macOS |
| `stitchgram-service` | The service |
| `stitchgram-guard` | Ends a command when the service ends |

Up to version 0.7.4 the service of a checkout ran in Bun and kept its configuration in the checkout. The next `bun run service:install` moves the configuration and the sessions to `~/.config/stitchgram`. The checkout keeps its copies until the new service is ready. When both folders have a different configuration, nothing changes.

When a new build does not become ready, `service:install` puts the previous program and its service back and ends with an error. The log has the reason.

`-- --identity <sha1|name>` selects one of several signing identities. `service:verify` finds the service by the name of its process, and also checks the signature and the icon. With `-- --login-item` it checks the login item too, and macOS asks for an administrator password to read it. Add `-- --remove-app` to `service:uninstall` to remove the launcher.

Every way to start refuses a second process when another listener holds the port. That process ends before it opens the data or connects to Telegram. Every service has 25 seconds for a clean stop.

## See what happens

The service records each call: who, when, from where, and the result.

```sh
stitchgram list_activity --limit 20
```

The [activity journal](../architecture/activity-journal.md) describes the record and its limits. On a Mac you can add the [menu bar app](../architecture/mac-app.md) at any time with `stitchgram app install`. It is optional.

## Profiles

The service creates or reuses a private operator key and prepares the `local` profile. **Every request requires a key.** A conflicting key in an existing local profile prevents startup. When only one profile exists, commands use it without `--profile`.

An agent is the exception. When Claude Code, Codex or another known agent runs the CLI, the operator key works only with `--profile local`. Otherwise the command ends with `AGENT_NEEDS_KEY`. This prevents an accident. It does not stop a program that wants the key: the agent runs as you and can read your files.

An explicit `API_AUTH_TOKEN` selects the operator key and bypasses automatic profile creation. It needs at least 32 characters. It is required when binding outside `127.0.0.1` or `localhost`. Keep the listener private. Protect credentials and message contents in transit if clients connect over a network.

A profile contains the service address, one credential, an optional request timeout in milliseconds and an optional [account name](../architecture/several-accounts.md). The default timeout is 30 seconds. For a separate client, prepare a private JSON file outside the checkout. Replace the placeholder with the credential appropriate to that client.

```json
{
  "url": "http://127.0.0.1:3033",
  "token": "<issued credential>",
  "timeoutMs": 30000
}
```

Set `PROFILE_FILE` to that file's path and import it under a distinct name.

```sh
stitchgram configure --name workstation --file "$PROFILE_FILE"
```

To keep the credential out of files, use `--file -` and give the JSON through standard input. `stitchgram remove_profile --name workstation --confirm` deletes a profile.

The CLI stores named profiles in `~/.config/stitchgram/profiles/<name>.json` with mode `0600`. Select this one with `--profile workstation`. An explicitly named profile must exist. Give an agent a [chat key](../architecture/chat-keys.md) and a test runner a bot grant, never the operator key.
