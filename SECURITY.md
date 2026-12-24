# Security

## Report a problem

**Do not open a public issue for a vulnerability.** Report it in private: the **Security** tab of this repository → **Report a vulnerability**. Say which version you use, what can happen and how to see it. Do not send a session, a key or messages.

Fixes go into the newest release only.

## What StitchGram protects

| Against | How |
| --- | --- |
| An agent that uses its key for other chats | The service checks each call. A chat key opens only its chats, for a limited time and number of calls. |
| A message that you did not approve | With `--writing ask` you see the exact text, and the service sends exactly that, once. In the Mac app, Allow asks for Touch ID or your password. |
| A message to a stranger | Direct messages go only to people in your list. |
| A leaked sign-in code | No key opens Telegram's service chat with the codes, also not the operator key. |
| A copied disk or backup of a Mac | The session is in the login keychain, which macOS encrypts. |
| Other users of the computer | The keys, the journal, the log on a Mac and the session on Linux are private files. On Linux the log is in the system journal, and the system decides who can read it. The service listens only on this computer. |
| A changed download | The installer checks the signature of each release. |

## What it does not protect

- **A program that runs as you.** It can read your files, also the operator key and the journal, and it can start StitchGram as you do, also to get the session from the keychain. Run an agent that you do not trust as another user or on another computer. On Linux you can instead [give the service its own user](docs/guide/service.md#give-the-service-its-own-user-on-linux).
- **The disk of a Linux computer.** There the session is a private file without encryption. Use an encrypted disk.
- **Text in a chat that tries to give orders.** The service marks it as data, but a model can still follow it. Give each agent only the chats that it needs.
- **Names.** An answer can contain the name or the photo of a person outside the opened chats, for example the author of a forwarded message.
- **Linux approvals.** Whoever has the operator key can approve. When the service has [its own user](docs/guide/service.md#give-the-service-its-own-user-on-linux), only an administrator reaches that key.

## If something leaked

| What | Do this |
| --- | --- |
| The session, for example with a stolen computer | `stitchgram logout --confirm`, or on the phone: **Telegram → Settings → Devices** → end the session. Then `stitchgram setup`. |
| The operator key | `stitchgram rotate_key --confirm` |
| A chat key | `stitchgram revoke_key --profile local --id <id>`, or **Access** in the app |
| A bot key | `stitchgram revoke_test_admin --profile local --id <id>` |

The journal shows what a key did: `stitchgram list_activity --profile local`.
