import {
  createDefaultLaunchdHostAdapter,
  type LaunchdHostAdapter,
  PLUTIL_PATH,
} from 'stitchkit/service-host';
import { z } from 'zod';

const definition = z.object({ ProgramArguments: z.array(z.string()).min(1) });
const answer = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });

/** launchd with one possible job. It reads real definition files and starts nothing. Waiting costs no time. */
export function fakeLaunchd() {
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
  return { adapter, calls };
}
