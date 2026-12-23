import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { accountName, MAIN_ACCOUNT } from '@stitchgram/shared';
import { writeFileAtomicSync } from 'stitchkit/files';
import { z } from 'zod';

/** Private files of one account. None of them is shared between accounts. Its session is in `core/session.ts`. */
export interface AccountFiles {
  name: string;
  recipientsFile: string;
  eventsFile: string;
}

/** Version 0.3.1 also named the session file here. That field has no meaning now. */
const extraAccount = z.object({
  name: accountName.refine(
    (name) => name !== MAIN_ACCOUNT,
    'The main account is configured in .env',
  ),
});
const accountsFile = z.strictObject({ accounts: z.array(extraAccount) });

function readExtra(root: string): z.infer<typeof extraAccount>[] {
  const path = resolve(root, 'accounts.json');
  return existsSync(path)
    ? accountsFile.parse(JSON.parse(readFileSync(path, 'utf8'))).accounts
    : [];
}

/** The main account comes first. Two clients on one session would damage it, so a repeated name stops the start. */
export function readAccounts(root: string): [AccountFiles, ...AccountFiles[]] {
  const names = readExtra(root).map(({ name }) => name);
  const twice = names.find((name, at) => names.indexOf(name) !== at);
  if (twice) throw new Error(`accounts.json names ${twice} twice`);
  return [
    {
      name: MAIN_ACCOUNT,
      recipientsFile: resolve(root, 'watch.json'),
      eventsFile: resolve(root, 'events.json'),
    },
    ...names.map((name) => ({
      name,
      recipientsFile: resolve(root, `watch.${name}.json`),
      eventsFile: resolve(root, `events.${name}.json`),
    })),
  ];
}

const writeAccounts = (root: string, accounts: z.infer<typeof extraAccount>[]) =>
  writeFileAtomicSync(
    resolve(root, 'accounts.json'),
    `${JSON.stringify(accountsFile.parse({ accounts }), null, 2)}\n`,
    { mode: 0o600 },
  );

/** Remembers an account after its first sign-in. The main account and a listed one stay as they are. */
export function rememberAccount(root: string, name: string): void {
  const accounts = readExtra(root);
  if (name === MAIN_ACCOUNT || accounts.some((known) => known.name === name)) return;
  writeAccounts(root, [...accounts, { name }]);
}

/** Forgets an account after its sign-out, with its people and event settings: the next account of this name starts empty. */
export function forgetAccount(
  root: string,
  { name, recipientsFile, eventsFile }: AccountFiles,
): void {
  const accounts = readExtra(root).filter((known) => known.name !== name);
  writeAccounts(root, accounts);
  for (const file of [recipientsFile, eventsFile]) rmSync(file, { force: true });
}
