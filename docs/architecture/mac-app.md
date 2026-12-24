---
title: macOS app
description: The optional menu bar app, its installation, and its boundary with the service.
status: active
created: 2026-12-22 12:05 +04:00
updated: 2026-12-23 09:25 +04:00
type: architecture
---

# macOS app

The app shows what the service does. The menu bar panel lists the latest calls. The window has the full [journal](activity-journal.md), everyone who has access, and the service with its accounts. The owner can grant, change and revoke access there, add and sign out accounts, and manage the service of this Mac.

**The app is optional.** It holds no Telegram session. Without it, the service, CLI, SDK, HTTP and MCP work completely. On Linux there is no app and nothing else is missing.

## Install

The [install command](../guide/service.md#install) brings the app on a Mac with Apple silicon, and the setup continues in its window. The program carries the signed app inside.

```sh
stitchgram app install            # install or update, then open
stitchgram app status
stitchgram app uninstall          # the service, profiles and journal stay
```

From a checkout, `bun run app:install` builds and installs in one step, and `bun run build:cli -- --with-app` builds a program with the app inside. Both need Swift and a Developer ID identity. The app goes to `~/Applications/StitchGram.app` and needs macOS 14 or later on Apple silicon. The installer accepts only an app with the developer signature of the program that installs it, and checks this before the running version quits. It refuses to replace another product at that path.

**An update keeps the app as it was.** An app that runs without a window comes back in the menu bar only.

**At login** the app appears in the menu bar without a window, also when its window was open before the restart. The first start of the installed app turns **Open at login** on in Service. After that only you change it, there or in System Settings.

The archive is signed and not notarized. The CLI installs it without a warning. For a copy that people download in a browser, notarize it first.

## Sign in

On a new Mac the app opens the sign-in window by itself: the two values from Telegram, a code to scan, and the password if the account has one. **Use Phone Number Instead** asks for the number and the code from Telegram. When the service reports that it is signed out, the same window signs in again.

The app draws the questions and nothing more. It starts the StitchGram program with `setup --screen app` or `login --screen app` and exchanges [JSON lines](../../packages/core/src/operator/conversation.ts) with it over standard input and output. The program talks to Telegram, and the app stores no answer. When the window closes, the sign-in ends and a paused service starts again.

The app starts the program that installed the service, because every installation has its own configuration. The service's launchd file names it in `STITCHGRAM_PROGRAM`, so a service from a checkout signs in from the app too. A service that an older version set up does not have this name. Run the installer again, or `bun run service:install` in the checkout.

## Panel

The header has the account's name, username and ID. A click on the username or the ID copies it. The connection state on the right opens Service. The three numbers are for the last 24 hours.

**Clear** empties the Recent list and removes the orange colour of the problem count. It deletes nothing: Activity keeps every record. New calls appear in the list again, and a call that was running during Clear still shows its result. Each connection has its own Clear.

## Close and quit

**Quit** keeps the app in the menu bar. It works the same from the Dock, from the app menu and with ⌘Q: the window closes and the Dock icon goes away. It also ends a sign-in that is still open.

**Quit Options ▸ Quit Completely** (⌥⌘Q) ends the app. It is in the Dock menu, in the app menu and in the menu of the menu bar item (right click). Logout, restart, an update and an AppleScript request also end the app.

The service continues to run in both cases.

## Manage access

**Waiting for you.** When a [chat key](chat-keys.md#approve-a-write) must ask before it writes, its requests come first in Access. Each one shows the chat, the key, the full text and the messages it touches. Allow asks for Touch ID or the Mac password and sends the write once. Deny drops it without a question. If you cancel, the request keeps waiting. The panel, the menu bar item and the sidebar show the number of waiting writes. The panel and the sidebar also have a button that opens the requests. The app decides only for the service on the same Mac.

**Chat keys.** The plus button next to Access to chats creates a [key for chosen chats](chat-keys.md): its name, chats, writing, end and limits. Configure changes them without a new key. The app asks for Touch ID or the Mac password when a key gets more freedom to write without asking: a new key or a changed one with writing **Allowed**, and more chats, time or writes for such a key. Everything else needs no confirmation.

**Bot keys.** The plus button in Access creates a [scoped key](scoped-testing.md) for one bot. The app shows the key once. Configure changes its end, limits and permissions without a new key. Revoke asks for confirmation. A key that nobody has used for two weeks is marked in orange.

**People.** The plus button allows direct messages to one more person or bot. The app finds the person in the account's chats, or in Telegram by exact username, and then asks for Touch ID or the Mac password. The list shows the name, username and ID from Telegram. The small label under them is your note, your own text from `watch.json`. Edit Note changes it, and Telegram does not see it.

The operator key alone cannot change this list, because every agent can hold it. `POST /recipients/add`, `POST /recipients/note` and `POST /recipients/remove` accept a request only when all of this is true:

- the request comes over loopback on the service's own Mac;
- the process at the other end of the connection runs `~/Applications/StitchGram.app`;
- its signature is intact, and it has the Developer ID of the team that signed the service.

The [service checks this](../../packages/core/src/access/owner-app.ts) with the system's process table and `codesign`. The caller's own description does not count. An installed program compares the app with its own signature. A service from a checkout runs Bun, so it uses the signature of `StitchGram Service.app`. If you build from source, sign both with your own team. A service without a Developer ID signature refuses and says why. The three operations are not in the CLI, MCP or SDK. Each attempt is in the journal. For a service on another computer, the app shows the list and cannot change it.

This stops a request through the service. A program that runs as the same user can still edit the private `watch.json` directly. Protect that account.

## Notifications

The app notifies about four things: a write that waits for you, a refused call, a change that Telegram did not confirm, and a connection that stays lost for 30 seconds. Ordinary calls are silent, and so are problems from before the app started. Repeated refusals of one caller share one notification, at most one a minute, with a count. Notifications name the caller, the operation and the chat. They never contain message text.

One chat key has one notification for all its waiting writes, and it goes away with the last decision. A click opens Access or the record. The switch is in Service, and macOS has its own switch for the app.

## Several accounts

Service lists every [account](several-accounts.md) with its state. **Add Account…** asks for a short name and shows a code to scan. Switch to the new account on the phone first. The service works until the sign-in is complete, and then it restarts. If you close the window, nothing changes. **Sign In…** appears next to an account whose session has ended.

**Sign Out…** in the menu of an account ends its session at Telegram. It asks for a confirmation and for Touch ID or the Mac password. The service cannot run without `main`, so signing that account out also removes the service.

With several accounts, Access has a choice of the account. Chat search, photos, new keys and the people list belong to the chosen one. Requests that wait for you come from every account, and each one names its own. A key whose account is not connected stays visible under `main` with a mark, so you can still revoke it.

## Manage the service

These controls appear for the service that launchd runs on this Mac. The app runs the same [commands](../guide/service.md#manage-the-service) that you can run in a terminal.

| In Service | What it does |
| --- | --- |
| Restart, Stop, Start | Asks first when calls can be interrupted |
| Updates | Looks for a release. **Install** checks its signature, replaces the program, restarts the service and opens the new app |
| Owner key | Replaces the key. The previous one stops working at once, and the app names the connections that still have it |
| Port | Moves the service. If it does not start on the new port, the previous one comes back |
| Uninstall StitchGram… | Removes the service, the app and the program. By default every account signs out first |

Everything except the first row asks for Touch ID or the Mac password before it changes something. A service from a checkout has no install and uninstall buttons: Git updates it, and `bun run service:uninstall` removes it.

Two settings stay in files, because each one opens your messages to something outside the app: [forwarding of incoming messages](durable-events.md) and [listening on the network](../guide/service.md#manage-the-service).

## Connections

A connection is a saved [profile](../guide/service.md#profiles): an address and an owner key. **Add Connection…** asks the service first and saves only a connection that works. It warns about plain HTTP outside this Mac. macOS lets the app use plain HTTP only inside the local network. The key goes to the program through standard input and never through its arguments.

## Move between views

A record links to all activity of its caller, to all activity in its chat, and to the chat in the Telegram app. The rows in Access have the same links in their menus. A chat without a username opens by ID, which depends on the installed Telegram app. Telegram has no link to a small group without a username.

## Boundary

| | Service | App |
| --- | --- | --- |
| Bundle | `StitchGram Service.app`, `com.stitchgram.service` | `StitchGram.app`, `com.stitchgram.app` |
| Started by | launchd | The user, or macOS at login unless the user turns that off |
| Owns | Telegram session, authorization, journal | Window state and the selected connection |

- The app reads the [profiles](../guide/service.md#profiles), and the StitchGram program writes them. The app skips bot keys and keys for chosen chats, because they cannot open the journal. A profile for a service on another computer works the same way.
- It uses the public operator interface: the live journal feed, history pages, the access list, chat search, profile photos, keys, decisions about waiting writes and the people list. It cannot write a message of its own.
- Photos come from the service. The app makes no Telegram requests and keeps photos only in memory. A peer without a photo shows its first letter.
- A caller that names its agent runtime has the mark of Claude, Codex, OpenCode, Gemini, Cursor or Antigravity. The [build](../../packages/core/src/macos/app/agent-icons.ts) draws the marks from `@lobehub/icons-static-svg` and puts them in the app. Another runtime is shown by its name.
- The controls of the service appear only for the one that launchd runs on the same Mac. A loopback address that leads to another computer does not show them.

## Source

The app is [Swift](../../macos/StitchGramApp/Sources) on AppKit and SwiftUI, without a web view. The menu bar panel, the start at login and the two ways to quit come from `stitchkit-macos`, which other menu bar apps share. The build [generates its network client](../../packages/core/src/macos/app/swift-client.ts) from the Zod contracts, so a contract change that breaks the app fails the build. An outcome that a newer service adds is shown as unknown instead of failing the list.

```sh
bun run app:check     # app logic and its requests to the fixture service
bun run app:dev       # a separate development app with invented data, -- --sign-in for the sign-in
bun run --cwd packages/core app:snapshot "$OUTPUT_DIR"
bun run --cwd packages/core app:snapshot "$OUTPUT_DIR" --screen
```

`app:dev` and `app:snapshot` use a [fixture service](../../packages/core/scripts/fixture-service.ts) and a [fixture program](../../packages/core/scripts/fixture-program.ts). They never touch the account or saved profiles.

Without `--screen`, the snapshots are for layout checks only. They have no glass, shadows or accent colors. With `--screen`, the command makes the four pictures of the README. It covers a part of the main screen for a few seconds and photographs the live windows over a backdrop. It waits until nobody types and no other program keeps a small window over the scene. It takes the keyboard for a moment and gives it back. The terminal needs the Screen Recording permission.

The views of the window and the panel exist only while they are open. The history goes with the window. The panel and the window share one connection. When the service stops, the app keeps the last list, shows the state and reconnects.
