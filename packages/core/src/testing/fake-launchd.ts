import {
  createDefaultLaunchdHostAdapter,
  type LaunchdHostAdapter,
  PLUTIL_PATH,
} from 'stitchkit/service-host';
import { z } from 'zod';

const definition = z.object({ ProgramArguments: z.array(z.string()).min(1) });
const answer = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });

/** The answer of codesign about a file that `team` signed, with the identifier of the service. */
const signature = (path: string, team: string) => ({
  exitCode: 0,
  stdout: '',
  stderr: `Executable=${path}\nIdentifier=com.stitchgram.service\nCodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+1 location=embedded\nCDHash=${'a'.repeat(40)}\nAuthority=Developer ID Application: Example (${team})\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\nTeamIdentifier=${team}\n`,
});

/**
 * launchd with one possible job. It reads real definition files and starts nothing. Waiting costs no time.
 * `signedBy` names the team of a file, or null for a file without a valid signature. It is asked the same about
 * a process by its number: one whose file was replaced has no valid signature any more.
 */
export function fakeLaunchd(signedBy: (path: string) => string | null = () => null) {
  const real = createDefaultLaunchdHostAdapter();
  const calls: string[] = [];
  let job: { command: string[]; path: string; pid: number } | null = null;
  let [clock, pid] = [0, 40_000];
  const adapter: LaunchdHostAdapter = {
    ...real,
    now: () => clock,
    async sleep(ms) {
      clock += ms;
    },
    async runCommand(executable, args, options) {
      if (executable === PLUTIL_PATH) return real.runCommand(executable, args, options);
      if (executable === '/usr/bin/codesign') {
        const file = args.at(-1) ?? '';
        const team = signedBy(file);
        return team
          ? signature(file, team)
          : { exitCode: 1, stdout: '', stderr: 'code object is not signed at all' };
      }
      // Neither the apps nor the processes of this Mac belong to the test.
      if (executable !== '/bin/launchctl')
        return answer(executable === '/usr/bin/osascript' ? '[]' : '');
      const [action = '', target = '', path = ''] = args;
      if (action !== 'print') calls.push(action);
      else if (!target.includes('com.')) return answer('domain');
      if (action === 'bootstrap') {
        const show = ['-convert', 'json', '-o', '-', path];
        const { stdout } = await real.runCommand(PLUTIL_PATH, show);
        const { ProgramArguments: command } = definition.parse(JSON.parse(stdout));
        pid += 1;
        job = { command, path, pid };
        return answer('');
      }
      if (!job || !target.endsWith('com.stitchgram.service'))
        return { exitCode: 113, stdout: '', stderr: 'Could not find service in domain' };
      if (action === 'bootout') {
        job = null;
        return answer('');
      }
      const { command } = job;
      return answer(
        `${target} = {\n\tpath = ${job.path}\n\tstate = running\n\tprogram = ${command[0]}\n\targuments = {\n${command.map((part) => `\t\t${part}\n`).join('')}\t}\n\tpid = ${job.pid}\n\tlast exit code = (never exited)\n}`,
      );
    },
  };
  /** Runs a definition that another version wrote. */
  async function start(path: string, text: string) {
    await Bun.write(path, text);
    await adapter.runCommand('/bin/launchctl', ['bootstrap', 'gui/501', path]);
  }
  return { adapter, calls, start, pid: () => String(job?.pid) };
}
