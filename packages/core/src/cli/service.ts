import { existsSync, rmSync, writeSync } from 'node:fs';
import { accountName, MAIN_ACCOUNT } from '@stitchgram/shared';
import { defineCliCommand } from 'stitchkit/cli';
import { AppError } from 'stitchkit/contract';
import { runTextCommand } from 'stitchkit/process';
import { explainHostRefusal } from 'stitchkit/service-host';
import { z } from 'zod';
import { loadOnDemand } from '../core/load-on-demand';
import {
  commandPrefix,
  foldersOf,
  installedProgram,
  installerFolder,
  standalone,
  stateRoot,
} from '../core/paths';
import { accountSessions } from '../core/session';
import { stitchGramVersion } from '../core/version';
import { environment } from '../env';
import { findServiceManager, serviceManager } from '../host/manager';
import {
  answeringService,
  becomesReady,
  connectedUsers,
  servicePort,
} from '../host/service';
import { separateUser } from '../linux/separate-user';
import {
  appStatus,
  bundledApp,
  hasBundledApp,
  installApp,
  uninstallApp,
} from '../macos/app/install';
import { serviceLogPath } from '../macos/service-log';
import { appConversation, type Conversation, cancelled } from '../operator/conversation';
import { untilEnded } from '../operator/converse';
import { migrateRuntimeFolders } from '../operator/migrate-folders';
import { changePort } from '../operator/port';
import { notListed, settle } from '../operator/settle';
import { type Installation, login, setup } from '../operator/setup';
import { rotateKey, signOut } from '../operator/sign-out';
import { line, terminalConversation, title } from '../operator/terminal';
import { uninstall } from '../operator/uninstall';
import { installLatest, latestVersion, update } from '../operator/update';
import { listThisProgram, unlistFromStitchMux } from '../programs/stitchmux';

const sessions = accountSessions(stateRoot);

/** The Telegram client loads only for a sign-in. Every other command stays a remote client. */
function installation(person: Conversation, signal: AbortSignal): Installation {
  // The keychain gives an item only to the program that made it, and the service is the installed program.
  if (!standalone && process.platform === 'darwin')
    throw new AppError('CHECKOUT', {
      message: 'On a Mac only the installed program manages the account.',
      status: 400,
      hint: 'Run `bun run setup` once. Then use `stitchgram` instead of `bun run cli`.',
    });
  return {
    root: stateRoot,
    sessions,
    person,
    signal,
    manager: findServiceManager(),
    signIn: async (options) =>
      // load-on-demand: the Telegram client costs about 200 ms, and only a sign-in uses it here.
      (await loadOnDemand(() => import('../operator/sign-in'))).signIn(options),
    ready: becomesReady,
    users: connectedUsers,
  };
}

/** Work without questions. Its result says what happened. */
const silent = () =>
  installation(
    {
      keys: () => Promise.reject(cancelled()),
      ask: () => Promise.reject(cancelled()),
      show() {},
    },
    new AbortController().signal,
  );
// load-on-demand: the Telegram client costs about 200 ms, and only a sign-out uses it here.
const endSession: Parameters<typeof signOut>[2] = async (options) =>
  (await loadOnDemand(() => import('../operator/end-session'))).endSession(options);
const confirm = z.literal(true).describe('States that you want this.');

const screen = z
  .enum(['auto', 'terminal', 'app'])
  .default('auto')
  .describe(
    'Where the questions appear. `app` is for the StitchGram app, which draws them itself.',
  );
type Screen = z.infer<typeof screen>;

function toTheApp(text: string) {
  try {
    writeSync(1, text);
  } catch {
    // The app has quit. The work that does not need a person still finishes.
  }
}
const conversation = (choice: Screen, end: () => void, signal: AbortSignal) =>
  choice === 'app'
    ? appConversation(process.stdin, toTheApp, end)
    : terminalConversation(commandPrefix, signal);

/** Whether this Mac has a person at its screen. A shell over SSH does not. */
async function hasDesktop(): Promise<boolean> {
  if (environment.SSH_CONNECTION) return false;
  const { stdout } = await runTextCommand({
    executable: '/bin/launchctl',
    args: ['managername'],
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 5_000,
  });
  return stdout.trim() === 'Aqua';
}

/** Installs the app that this program carries. The new app opens its own sign-in window. */
async function continuesInApp(choice: Screen): Promise<boolean> {
  // The app starts this program again, so it has to be where the app looks for it.
  if (
    choice !== 'auto' ||
    process.execPath !== installedProgram ||
    !hasBundledApp() ||
    !(await hasDesktop())
  )
    return false;
  const known = await findServiceManager()?.status();
  const { installed } = await appStatus();
  const { action } = await installApp(bundledApp(), {
    open: !installed || !known?.installed,
  });
  if (known?.installed) return false;
  title('StitchGram');
  line(
    `The app is ${action === 'unchanged' ? 'installed' : action}. Continue in its window.`,
  );
  line();
  line(`To answer here instead: ${commandPrefix} setup --screen terminal`);
  line();
  return true;
}

const converse = (choice: Screen, work: (here: Installation) => Promise<void>) =>
  untilEnded(
    (end, signal) => conversation(choice, end, signal),
    (person, signal) => work(installation(person, signal)),
  );

const state = z.looseObject({
  installed: z.boolean(),
  running: z.boolean(),
  startsAtBoot: z.boolean(),
  unfinished: z
    .boolean()
    .describe('An installation of the service was cut off. `service start` finishes it.'),
});

/** These commands own the account on this computer. They never go through a profile. */
export const serviceCommands = [
  defineCliCommand({
    name: 'setup',
    description:
      'Connect Telegram and keep the service running. Run it again to repair or update.',
    input: z.strictObject({ screen }),
    async handler({ input }) {
      if (await continuesInApp(input.screen)) return;
      await converse(input.screen, async (here) => {
        if (input.screen !== 'app') title('StitchGram setup');
        await setup(here);
        if (input.screen === 'app') return;
        title('Ready. Give an agent a key for one chat:');
        line(
          `${commandPrefix} issue_key --profile local --name "My agent" --chats "@telegram" --writing ask`,
        );
        line();
      });
    },
  }),
  defineCliCommand({
    name: 'login',
    description: 'Sign in to Telegram again, or add an account with --name.',
    input: z.strictObject({
      name: accountName
        .default(MAIN_ACCOUNT)
        .describe('The account to sign in. A new name adds one.'),
      screen,
    }),
    async handler({ input }) {
      await converse(input.screen, async (here) => {
        if (input.screen !== 'app')
          title(
            input.name === MAIN_ACCOUNT
              ? 'Sign in to Telegram'
              : `Sign in to the account "${input.name}"`,
          );
        await login(here, input.name);
      });
    },
  }),
  defineCliCommand({
    name: 'logout',
    description:
      'Sign out of Telegram: end the session there and delete it here. The journal, the keys and the archives stay.',
    input: z.strictObject({
      name: accountName.default(MAIN_ACCOUNT).describe('The account to sign out.'),
      confirm,
    }),
    output: z.object({
      accounts: z.array(
        z.object({ account: z.string(), result: z.enum(['ended', 'already-ended']) }),
      ),
      service: z
        .enum(['running', 'removed', 'none'])
        .describe(
          '`removed`: nothing runs without the main account. `setup` brings it back.',
        ),
      signedIn: z
        .array(z.string())
        .describe(
          'Accounts that are still signed in, also without a running service. Sign each one out with --name.',
        ),
    }),
    handler: ({ input }) =>
      explainHostRefusal(() => signOut(silent(), [input.name], endSession)),
  }),
  defineCliCommand({
    name: 'rotate_key',
    description:
      'Replace the operator key. The previous one stops working at once. Keys for chats and bots stay.',
    input: z.strictObject({ confirm }),
    output: z.object({
      profile: z.literal('local'),
      otherProfiles: z
        .array(z.string())
        .describe('Profiles here that still have the previous key.'),
    }),
    handler: () =>
      explainHostRefusal(async () => ({
        profile: 'local' as const,
        ...(await rotateKey(silent())),
      })),
  }),
  defineCliCommand({
    name: 'change_port',
    description:
      'Move the service to another port of this computer. If it does not start there, the previous port comes back.',
    input: z.strictObject({ port: z.number().int().min(1024).max(65535), confirm }),
    output: z.object({
      port: z.number(),
      previousPort: z.number(),
      otherProfiles: z
        .array(z.string())
        .describe(
          'Profiles here that still have the previous port. Programs outside need the new address too.',
        ),
    }),
    handler: ({ input }) => explainHostRefusal(() => changePort(silent(), input.port)),
  }),
  defineCliCommand({
    name: 'update',
    description:
      'Install the newest release: the program, its service and the app. The signature is checked first.',
    input: z.strictObject({
      check: z
        .boolean()
        .default(false)
        .describe('Only say whether there is a newer version.'),
    }),
    output: z.object({
      action: z.enum(['current', 'available', 'updated']),
      version: z.string(),
      latest: z.string(),
    }),
    handler({ input }) {
      if (!standalone)
        throw new AppError('CHECKOUT', {
          message: `This is a checkout. Update it with Git, then run: bun install && bun run service:${process.platform === 'darwin' ? 'install' : 'restart'}`,
          status: 400,
        });
      return explainHostRefusal(() =>
        update(
          { version: stitchGramVersion, latest: latestVersion, install: installLatest },
          input.check,
        ),
      );
    },
  }),
  defineCliCommand({
    name: 'settle',
    description:
      'For the installer: bring the service and the app of this computer to the version of this program.',
    input: z.strictObject({}),
    output: z.object({ ok: z.boolean(), said: z.array(z.string()) }),
    exitCode: ({ ok }) => (ok ? 0 : 1),
    async handler() {
      await migrateRuntimeFolders({ cleanLegacyRun: false }).catch((error: unknown) => {
        // Legacy log migration is best-effort and must not block settling an updated installation.
        process.stderr.write(
          `runtime log migration skipped: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      });
      const result = await settle({
        manager: findServiceManager(),
        answers: async () => (await answeringService(servicePort())).running,
        app: hasBundledApp()
          ? {
              status: () => appStatus(),
              install: (open) => installApp(bundledApp(), { open }),
            }
          : null,
        list: listThisProgram,
        command: commandPrefix,
      }).catch((error: unknown) => ({
        ok: false,
        said: [
          error instanceof Error ? error.message.replace(/\s+/g, ' ') : String(error),
        ],
      }));
      // The installer shows the last line to a person, so this is text and never JSON.
      for (const text of result.said) process.stderr.write(`${text}\n`);
      return result;
    },
  }),
  defineCliCommand({
    name: 'serve',
    description: 'Run the service in this terminal instead of the background.',
    // An agent can keep it running for hours, so it is no step in a conversation.
    serves: true,
    input: z.strictObject({}),
    async handler() {
      // load-on-demand: this module starts the service when it loads, so no other command may load it.
      const { stopped } = await loadOnDemand(() => import('../server/index')).catch(
        (error: unknown) => {
          // Nothing is connected yet, so the reason is about the configuration and names no chat.
          throw new AppError('SERVICE_NOT_STARTED', {
            message: error instanceof Error ? error.message : String(error),
            status: 500,
            cause: error,
          });
        },
      );
      await stopped;
    },
  }),
  defineCliCommand({
    name: 'service',
    description: 'Start, stop, restart or inspect the background service.',
    input: z.strictObject({ action: z.enum(['start', 'stop', 'restart', 'status']) }),
    output: state,
    handler({ input }) {
      const manager = serviceManager();
      return explainHostRefusal(async () => {
        if (input.action === 'start') await manager.install();
        else if (input.action !== 'status') await manager[input.action]();
        return manager.status();
      });
    },
  }),
  defineCliCommand({
    name: 'separate_user',
    description:
      'Linux, as root: run the service as a system user of its own, so other programs cannot read the sign-in.',
    input: z.strictObject({
      moveFrom: z
        .string()
        .regex(/^[a-z_][a-z0-9_-]*$/i)
        .optional()
        .describe(
          'Move the account of this user there: its sign-in, keys, bots and journal. The files of that user are then deleted.',
        ),
      confirm,
    }),
    output: z.object({
      user: z.string(),
      home: z.string(),
      command: z
        .string()
        .describe('Runs every other command as that user. It asks for `sudo`.'),
      moved: z.string().nullable(),
    }),
    handler({ input }) {
      if (process.platform !== 'linux' || !standalone || process.getuid?.() !== 0)
        throw new AppError('ROOT_ON_LINUX_REQUIRED', {
          message:
            'This needs an installed StitchGram on Linux and administrator rights.',
          status: 400,
          hint: 'Run: sudo "$(command -v stitchgram)" separate_user --confirm',
        });
      return explainHostRefusal(() =>
        separateUser({ executable: process.execPath, moveFrom: input.moveFrom }),
      );
    },
  }),
  defineCliCommand({
    name: 'uninstall',
    description:
      'Remove the service, the app and this program. Your keys and journal stay, and so does the sign-in without --signOut.',
    input: z.strictObject({
      signOut: z
        .boolean()
        .default(false)
        .describe(
          'First sign every account out of Telegram. If one fails, nothing is removed.',
        ),
    }),
    output: z.object({
      removed: z.array(z.string()),
      kept: z.array(z.string()),
      signedIn: z
        .array(z.string())
        .describe(
          'Accounts whose session is still saved here and still works. End it on the phone: Telegram → Settings → Devices.',
        ),
    }),
    async handler({ input }) {
      if (!standalone)
        throw new AppError('CHECKOUT', {
          message:
            'This is a checkout. Remove its service with: bun run service:uninstall',
          status: 400,
        });
      return explainHostRefusal(() =>
        uninstall(silent(), {
          endSession: input.signOut ? endSession : undefined,
          parts: [
            {
              name: 'background service',
              remove: () => findServiceManager()?.uninstall({ removeApp: true }),
            },
            {
              name: 'StitchGram app',
              remove: async () =>
                process.platform === 'darwin' &&
                (await appStatus()).installed &&
                uninstallApp(),
            },
            {
              name: installerFolder,
              remove: () =>
                existsSync(installerFolder) &&
                rmSync(installerFolder, { recursive: true }),
            },
            { name: process.execPath, remove: () => rmSync(process.execPath) },
            {
              name: 'entry in StitchMux',
              // Another copy of the program leaves the entry of the installed one.
              remove() {
                if (existsSync(installedProgram)) return false;
                const unlisted = unlistFromStitchMux(installedProgram);
                // The removal goes on. A script reads stdout, so the reason is not there.
                if (unlisted.status === 'failed')
                  process.stderr.write(`${notListed(unlisted.reason)}\n`);
                return unlisted.status === 'removed';
              },
            },
          ],
          keeps: [stateRoot, foldersOf().data, serviceLogPath()],
        }),
      );
    },
  }),
];
