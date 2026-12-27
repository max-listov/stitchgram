import { mkdtemp, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { runTextCommand } from 'stitchkit/process';
import { z } from 'zod';
import { foldersOf, SEPARATE_COMMAND, SEPARATE_HOME, SEPARATE_USER } from '../core/paths';

const rootFolders = foldersOf('/');
const CONFIG_DIR = relative('/', rootFolders.config);
const DATA_DIR = relative('/', rootFolders.data);
const STATE_DIR = relative('/', rootFolders.state);
const FOLDERS = [CONFIG_DIR, DATA_DIR, STATE_DIR];
/** What the installer keeps belongs to the program of one user, so it never moves. */
const INSTALLER = 'program';
const program = (home: string) => `${home}/.local/bin/stitchgram`;

/** Another account of this computer. A command for it runs with its rights and none of the variables of root. */
export interface SystemUser {
  name: string;
  uid: number;
  home: string;
}
type Line = readonly [string, ...string[]];
export type Run = (
  command: Line,
) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>;

const runAsRoot: Run = ([executable, ...args]) =>
  runTextCommand({
    executable,
    args,
    envPolicy: 'ambient',
    ownerLoss: 'terminate',
    timeoutMs: 5 * 60_000,
    exitCodes: 'any',
  });
/** Root opens the file, and the command only gets it as its input or output. */
const reading = (file: string, line: Line): Line => [
  ...(['/bin/sh', '-c', 'file=$1; shift; exec "$@" <"$file"', 'sh', file] as const),
  ...line,
];
const writing = (file: string, line: Line): Line => [
  ...(['/bin/sh', '-c', 'file=$1; shift; exec "$@" >"$file"', 'sh', file] as const),
  ...line,
];

/** The reason in an error of our own program. */
const ownError = z.object({ details: z.object({ message: z.string() }) });
function reasonOf(stderr: string): string | null {
  try {
    return ownError.parse(JSON.parse(stderr)).details.message;
  } catch {
    return null;
  }
}

const failed = (message: string) =>
  new AppError('SEPARATE_USER_FAILED', { message, status: 409 });

/** The definition of a system user, or null when there is none. */
async function findUser(run: Run, name: string): Promise<SystemUser | null> {
  const { exitCode, stdout } = await run(['/usr/bin/getent', 'passwd', name]);
  const [, , uid, , , home] = stdout.trim().split(':');
  return exitCode === 0 && uid && home ? { name, uid: Number(uid), home } : null;
}

export interface SeparateUserOptions {
  /** The program that runs now. */
  executable: string;
  /** Takes the account of this user over. */
  moveFrom?: string;
  run?: Run;
  /** Puts the command for the owner of the account into the search path. */
  command?: string;
}

/**
 * Gives the service a system user of its own. Its files then belong to that user, and a program without
 * administrator rights reads neither the sign-in nor the operator key. The service is an ordinary installation
 * in the home folder of that user, so every other command works in it as it is.
 */
export async function separateUser({
  executable,
  moveFrom,
  run = runAsRoot,
  command = SEPARATE_COMMAND,
}: SeparateUserOptions) {
  const must = async (line: Line) => {
    const result = await run(line);
    if (result.exitCode !== 0)
      throw failed(
        reasonOf(result.stderr) ??
          `${line[0]} ended with the code ${result.exitCode}: ${result.stderr.trim()}`,
      );
  };
  const as = (user: SystemUser, ...line: string[]): Line => [
    '/usr/sbin/runuser',
    ...['-u', user.name, '--', '/usr/bin/env', '-i', '-C', '/'],
    ...[`HOME=${user.home}`, `USER=${user.name}`, 'PATH=/usr/bin:/bin:/usr/sbin:/sbin'],
    ...[`XDG_RUNTIME_DIR=/run/user/${user.uid}`, ...line],
  ];

  const previous = moveFrom ? await findUser(run, moveFrom) : null;
  if (moveFrom && (!previous || previous.uid === 0 || previous.name === SEPARATE_USER))
    throw failed(`There is no other user ${moveFrom} whose account can move.`);

  let user = await findUser(run, SEPARATE_USER);
  if (user && user.home !== SEPARATE_HOME)
    throw failed(
      `The user ${SEPARATE_USER} exists with the home folder ${user.home}. StitchGram does not use it.`,
    );
  if (!user) {
    await must([
      '/usr/sbin/useradd',
      ...['--system', '--user-group', '--create-home'],
      ...['--home-dir', SEPARATE_HOME, '--shell', '/usr/sbin/nologin'],
      ...['--comment', 'StitchGram Telegram account service', SEPARATE_USER],
    ]);
    user = await findUser(run, SEPARATE_USER);
  }
  if (!user) throw failed(`The user ${SEPARATE_USER} was not created.`);
  const own = user;
  await must(['/usr/bin/chmod', '0700', SEPARATE_HOME]);
  // The service manager of this user starts at boot, without anyone signed in.
  await must(['/usr/bin/loginctl', 'enable-linger', own.name]);
  await must(['/usr/bin/systemctl', 'start', `user@${own.uid}.service`]);

  // Everything below the home folder is written with the rights of its owner, never as root.
  const target = program(own.home);
  await must(
    reading(
      executable,
      as(
        own,
        '/bin/sh',
        '-c',
        'umask 077 && mkdir -p "$1" && cat > "$2.new" && chmod 755 "$2.new" && mv -f "$2.new" "$2"',
        'sh',
        `${own.home}/.local/bin`,
        target,
      ),
    ),
  );
  const work = await mkdtemp('/var/tmp/stitchgram-');
  try {
    const script = join(work, 'owner');
    await Bun.write(script, ownerCommand(own));
    await must(['/usr/bin/install', '-m', '0755', script, command]);
    if (previous) await move(previous, join(work, 'account.tar'));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return { user: own.name, home: own.home, command, moved: previous?.name ?? null };

  async function move(from: SystemUser, archive: string) {
    const shell = (user: SystemUser, script: string, ...args: string[]) =>
      as(user, '/bin/sh', '-c', `umask 077 && cd "$HOME" && ${script}`, 'sh', ...args);
    const has = async (user: SystemUser, script: string) =>
      (await run(shell(user, script))).exitCode === 0;
    if (await has(own, `test -e ${CONFIG_DIR}/.env`))
      throw failed(`${own.home} already has an account. Nothing was moved.`);
    if (!(await has(from, `test -e ${CONFIG_DIR}/.env`)))
      throw failed(`${from.name} has no StitchGram account. Nothing was moved.`);
    if (await has(from, `grep -q "^API_AUTH_TOKEN=." ${CONFIG_DIR}/.env`))
      throw failed(
        `Programs of ${from.name} could have read API_AUTH_TOKEN in ${from.home}/${CONFIG_DIR}/.env. Remove that line first. The service then makes a new operator key.`,
      );
    const [before, after] = [program(from.home), target];
    await must(as(from, before, 'service', 'stop', '--json'));
    try {
      // The operator key stays behind: programs of that user could have read it, so the service makes a new one.
      await must(
        writing(
          archive,
          shell(
            from,
            `mkdir -p ${DATA_DIR} ${STATE_DIR} && tar -c --exclude=${CONFIG_DIR}/profiles --exclude=${CONFIG_DIR}/operator.key --exclude=${DATA_DIR}/${INSTALLER} --exclude=${STATE_DIR}/owner.sock ${FOLDERS.join(' ')}`,
          ),
        ),
      );
      await must(
        reading(archive, shell(own, 'tar -x --no-same-owner --no-same-permissions')),
      );
      await must(as(own, after, 'service', 'start', '--json'));
    } catch (error) {
      await run(as(own, after, 'service', 'stop', '--json'));
      await run(shell(own, `rm -rf ${FOLDERS.join(' ')}`));
      await run(as(from, before, 'service', 'start', '--json'));
      throw error;
    }
    // Only now, when the new service has the account, the old sign-in goes. The program and the profiles stay.
    await must(
      shell(
        from,
        `systemctl --user disable stitchgram.service && rm -f .config/systemd/user/stitchgram.service && systemctl --user daemon-reload &&
        find ${CONFIG_DIR} -mindepth 1 -maxdepth 1 ! -name profiles -exec rm -rf {} + &&
        find ${DATA_DIR} -mindepth 1 -maxdepth 1 ! -name ${INSTALLER} -exec rm -rf {} + &&
        rm -rf ${STATE_DIR} &&
        rm -f ${CONFIG_DIR}/profiles/local.json`,
      ),
    );
  }
}

/**
 * Runs StitchGram as its own user. Only an administrator gets past `sudo`. Without the program the command is
 * useless, and other users would take it for a service that is still there, so it goes with the program.
 */
const ownerCommand = ({ name, uid, home }: SystemUser) => `#!/bin/sh
# Runs StitchGram as the user ${name}, who owns the sign-in: ${SEPARATE_COMMAND.split('/').at(-1)} status
[ "$(id -u)" = 0 ] || exec sudo -- "$0" "$@"
/usr/sbin/runuser -u ${name} -- /usr/bin/env -i -C / HOME=${home} USER=${name} \\
  PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin XDG_RUNTIME_DIR=/run/user/${uid} \\
  TERM="\${TERM:-dumb}" LANG="\${LANG:-C.UTF-8}" SSH_CONNECTION="\${SSH_CONNECTION:-}" ${program(home)} "$@"
code=$?
[ -e ${program(home)} ] || rm -f ${SEPARATE_COMMAND}
exit "$code"
`;
