import { defineCliCommand } from 'stitchkit/cli';
import { z } from 'zod';
import { appStatus, bundledApp, installApp, uninstallApp } from '../macos/app/install';

const status = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
  running: z.boolean(),
  path: z.string(),
});

/** The app is optional. No other command depends on it. */
export const appCommands = [
  defineCliCommand({
    name: 'app',
    description:
      'macOS: install, inspect or remove the optional menu bar app. The service does not depend on it.',
    input: z.strictObject({
      action: z.enum(['install', 'status', 'uninstall']),
      open: z.boolean().default(true).describe('Open the app after installation.'),
    }),
    output: status.extend({
      action: z.enum(['installed', 'updated', 'unchanged', 'uninstalled']).optional(),
    }),
    handler({ input }) {
      if (input.action === 'install')
        return installApp(bundledApp(), { open: input.open });
      return input.action === 'uninstall' ? uninstallApp() : appStatus();
    },
  }),
];
