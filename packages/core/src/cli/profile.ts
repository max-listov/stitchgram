import { accountName } from '@stitchgram/shared';
import { createCliProfileStore, profileServers } from 'stitchkit/cli';
import { z } from 'zod';
import { profilesFolder } from '../core/paths';

export const profileSchema = z.strictObject({
  url: z.url(),
  token: z.string(),
  timeoutMs: z.number().int().positive().default(30_000),
  /** The account of every call with this profile. Without it, the main one. */
  account: accountName.optional(),
});
export const cliGlobals = z.object({
  profile: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  account: accountName.optional(),
});
/** `setup` writes this one for the service of this computer. */
const LOCAL = 'local';
type ProfileStore = ReturnType<typeof profileStore>;
/** Several profiles are no question while one of them is this computer's. */
const defaultName = (store: ProfileStore) =>
  store.getDefault() ?? (store.list().includes(LOCAL) ? LOCAL : undefined);
/** The profile of a call that names none. */
export const chosenProfile = (store: ProfileStore, name?: string) =>
  store.resolve(name ?? defaultName(store));
/** The services that this computer has a profile for. A key is looked at only for being there. */
export const knownServers = (store: ProfileStore) =>
  profileServers(
    { ...store, getDefault: () => defaultName(store) },
    { url: ({ url }) => url, key: ({ token }) => token },
  );
export function profileStore(directory = profilesFolder()) {
  return createCliProfileStore({
    directory,
    schema: profileSchema,
    createHint: (name) =>
      `stitchgram configure --name ${name} --file <private-profile.json>`,
  });
}
