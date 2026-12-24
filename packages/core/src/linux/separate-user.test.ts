import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEPARATE_HOME } from '../core/paths';
import { type Run, separateUser } from './separate-user';

/** A computer with the user `agent`. It carries nothing out and remembers who had to run what. */
function computer(options: { fails?: RegExp; has?: RegExp; users?: string[] } = {}) {
  const users = new Set(options.users ?? ['agent']);
  const calls: string[] = [];
  let script = '';
  const run: Run = async (line) => {
    const text = line.join(' ');
    const answer = (exitCode: number, stdout = '') => ({
      exitCode,
      stdout,
      stderr: 'no',
    });
    if (line[0] === '/usr/bin/getent') {
      const name = line[2] ?? '';
      const home = name === 'stitchgram' ? SEPARATE_HOME : `/home/${name}`;
      return users.has(name)
        ? answer(0, `${name}:x:900:900::${home}:/bin/sh\n`)
        : answer(2);
    }
    if (line[0] === '/usr/sbin/useradd') users.add(line.at(-1) ?? '');
    if (line[0] === '/usr/bin/install') script = readFileSync(line[3] ?? '', 'utf8');
    const user = /runuser -u (\S+)/.exec(text)?.[1] ?? 'root';
    if (/test -e|grep -q/.test(text)) {
      const asked = `${user} ${text}`;
      return answer(options.has?.test(asked) ? 0 : 1);
    }
    const what = [
      [/useradd/, 'useradd'],
      [/service (start|stop)/, ''],
      [/tar -c/, 'pack'],
      [/tar -x/, 'unpack'],
      [/disable stitchgram/, 'forget'],
      [/rm -rf/, 'remove'],
    ] as const;
    const found = what.find(([pattern]) => pattern.test(text));
    if (found)
      calls.push(`${user}: ${found[1] || /service (start|stop)/.exec(text)?.[1]}`);
    return answer(options.fails?.test(`${user} ${text}`) ? 1 : 0);
  };
  return { run, calls, script: () => script };
}
const ACCOUNT = /^agent .*test -e/;
const separate = async (run: Run, moveFrom?: string) => {
  const folder = mkdtempSync(join(tmpdir(), 'stitchgram-separate-'));
  const executable = join(folder, 'stitchgram');
  writeFileSync(executable, 'program');
  try {
    return await separateUser({ executable, moveFrom, run }).catch(
      (error: Error) => error.message,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

test('the account moves, and the old copy goes last', async () => {
  const { run, calls, script } = computer({ has: ACCOUNT });
  expect(await separate(run, 'agent')).toMatchObject({
    user: 'stitchgram',
    home: SEPARATE_HOME,
    moved: 'agent',
  });
  expect(calls).toEqual([
    'root: useradd',
    'agent: stop',
    'agent: pack',
    'stitchgram: unpack',
    'stitchgram: start',
    'agent: forget',
  ]);
  // The caller chooses no variable that reaches the program, except these three.
  expect(script()).toContain('/usr/bin/env -i ');
  expect(script().match(/\$\{\w+/g)).toEqual(['${TERM', '${LANG', '${SSH_CONNECTION']);
});

test('a service that does not start gives the account back', async () => {
  const { run, calls } = computer({
    has: ACCOUNT,
    fails: /^stitchgram .*service start/,
  });
  expect(await separate(run, 'agent')).toContain('ended with the code 1');
  expect(calls.slice(-4)).toEqual([
    'stitchgram: start',
    'stitchgram: stop',
    'stitchgram: remove',
    'agent: start',
  ]);
  expect(calls).not.toContain('agent: forget');
});

test('nothing changes for a wrong user, a second account or a known key', async () => {
  for (const [has, from, reason] of [
    [ACCOUNT, 'nobody2', 'There is no other user'],
    [ACCOUNT, 'stitchgram', 'There is no other user'],
    [/^agent .*(test -e|grep -q)/, 'agent', 'could have read API_AUTH_TOKEN'],
    [/test -e/, 'agent', 'already has an account'],
    [/never/, 'agent', 'has no StitchGram account'],
  ] as const) {
    const { run, calls } = computer({ has, users: ['agent', 'stitchgram'] });
    expect(await separate(run, from)).toContain(reason);
    expect(calls).toEqual([]);
  }
});
