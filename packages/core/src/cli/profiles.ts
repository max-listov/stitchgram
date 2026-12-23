import { existsSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { defineCliCommand } from 'stitchkit/cli';
import { AppError } from 'stitchkit/contract';
import { z } from 'zod';
import { profileSchema, type profileStore } from './profile';

const name = z.string().min(1).describe('The name of the profile.');

/** Connections of this user. They are private files, and no command prints the key in them. */
export const profileCommands = (store: ReturnType<typeof profileStore>) => [
  defineCliCommand({
    name: 'configure',
    description: 'Write a private named HTTP profile (0600).',
    input: z.strictObject({
      name,
      file: z
        .string()
        .min(1)
        .describe(
          'A JSON file with url and token. `-` reads it from standard input, so the key is never an argument.',
        ),
    }),
    output: z.object({ profile: z.string(), path: z.string() }),
    async handler({ input }) {
      const value = await (input.file === '-'
        ? text(process.stdin)
        : readFile(input.file, 'utf8')
      )
        .then(JSON.parse)
        .catch((cause: unknown) => {
          throw new AppError('PROFILE_NOT_READABLE', {
            message: 'The profile is not a readable JSON file.',
            status: 400,
            cause,
          });
        });
      const profile = profileSchema.safeParse(value);
      // The fields are named and never quoted: one of them is the key.
      if (!profile.success)
        throw new AppError('PROFILE_INVALID', {
          message: `The profile needs a url and a token. Wrong: ${[...new Set(profile.error.issues.map(({ path }) => path.join('.') || 'the file'))].join(', ')}.`,
          status: 400,
        });
      return { profile: input.name, path: store.write(input.name, profile.data) };
    },
  }),
  defineCliCommand({
    name: 'remove_profile',
    description:
      'Delete a named HTTP profile from this computer. The service and its keys stay.',
    input: z.strictObject({
      name,
      confirm: z.literal(true).describe('States that you want this.'),
    }),
    output: z.object({ removed: z.string() }),
    handler({ input }) {
      const path = store.pathFor(input.name);
      if (!existsSync(path))
        throw new AppError('PROFILE_UNKNOWN', {
          message: `There is no profile "${input.name}".`,
          status: 404,
        });
      if (store.getDefault() === input.name) store.clearDefault();
      rmSync(path);
      return { removed: input.name };
    },
  }),
];
