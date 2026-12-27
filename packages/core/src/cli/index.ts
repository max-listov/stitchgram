#!/usr/bin/env bun
import { createCli, defineSettingsCommand } from 'stitchkit/cli';
import { bootstrapPackageProcess } from 'stitchkit/process/bootstrap';
import { createAuthHook } from 'stitchkit/server';
import { z } from 'zod';
import { instructions } from '../core/instructions';
import { stitchGramSettings } from '../core/settings';
import { stitchGramVersion } from '../core/version';
import { appCommands } from './app';
import { commandSettings } from './present';
import { cliGlobals, profileStore } from './profile';
import { profileCommands } from './profiles';
import { remoteSurface } from './remote';
import { serviceCommands } from './service';
import { statusCommand } from './status';

async function main() {
  const store = profileStore();
  /** The service checks the key. The CLI only needs a selected profile. */
  const principal = z.object({ profile: z.string() });
  const authorize = createAuthHook({
    resolve: async () => null,
    resolveFromContext: (ctx) => {
      const result = principal.safeParse(ctx.principal);
      return result.success ? result.data : null;
    },
    rules: {
      account: 'authenticated',
      telegram: 'authenticated',
      test: 'authenticated',
      chats: 'authenticated',
    },
  });
  const cancelled = new AbortController();
  process.once('SIGINT', () => cancelled.abort());
  process.once('SIGTERM', () => cancelled.abort());
  await createCli({
    name: 'stitchgram',
    version: stitchGramVersion,
    instructions,
    ...remoteSurface(store),
    globalOptions: cliGlobals,
    context: (identity) => ({ principal: identity }),
    access: { gate: { beforeHandle: authorize } },
    signal: cancelled.signal,
    commandSettings,
    commands: [
      ...serviceCommands,
      defineSettingsCommand(stitchGramSettings()),
      statusCommand,
      ...profileCommands(store),
      ...appCommands,
    ],
  });
}

// The program also starts as the guard of a command, and as a command that must not have the rights of the service.
if (!bootstrapPackageProcess()) await main();
