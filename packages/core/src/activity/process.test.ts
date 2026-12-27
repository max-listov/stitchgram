import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename } from 'node:path';
import { cliOrigin } from '../cli/origin';
import { callerProcess } from './process';

// Uses this computer's real process table: a fixture cannot show that the layout is right.
test.if(process.platform === 'darwin' || process.platform === 'linux')(
  'a local connection names its process and folder',
  async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request, self) => {
        const peer = self.requestIP(request);
        const serverPort = self.port;
        if (!peer || !serverPort) return Response.json([]);
        const connection = { address: peer.address, port: peer.port, serverPort };
        return Response.json([
          callerProcess(connection),
          callerProcess({ ...connection, address: '192.0.2.4' }),
          callerProcess({ ...connection, port: serverPort }),
        ]);
      },
    });
    try {
      const child = Bun.spawn(
        [
          process.execPath,
          '-e',
          `console.log(await (await fetch("${server.url}")).text())`,
        ],
        {
          cwd: tmpdir(),
          stdout: 'pipe',
        },
      );
      const [client, elsewhere, service] = JSON.parse(
        await new Response(child.stdout).text(),
      );
      expect(client).toMatchObject({ pid: child.pid, cwd: realpathSync(tmpdir()) });
      expect(client.command).toContain(basename(process.execPath));
      // Another computer has no process here, and the service never names itself.
      expect([elsewhere, service]).toEqual([null, null]);
    } finally {
      await server.stop(true);
    }
  },
);

test('the CLI names the agent session or the terminal user and reads no other variables', () => {
  const machine = { host: 'Workstation', user: 'tester', cwd: '/work/shop' };
  expect(
    cliOrigin(
      { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'abc', SECRET_TOKEN: 'hidden' },
      machine,
    ),
  ).toMatchObject({
    harness: 'Claude Code',
    session: 'abc',
    conversation: 'abc',
    host: 'Workstation',
    cwd: '/work/shop',
  });
  // A name of the session does not hide the conversation, and a helper belongs to the one that the owner sees.
  expect(
    cliOrigin(
      {
        ANTIGRAVITY_AGENT: '1',
        ANTIGRAVITY_CONVERSATION_ID: 'helper',
        ANTIGRAVITY_ROOT_CONVERSATION_ID: 'root',
        STITCHMUX_ADDRESS: 'desk:tester',
      },
      machine,
    ),
  ).toMatchObject({
    harness: 'Antigravity',
    session: 'desk:tester',
    conversation: 'root',
  });
  const terminal = cliOrigin({ SECRET_TOKEN: 'hidden' }, machine);
  expect(terminal).not.toHaveProperty('harness');
  expect(terminal).not.toHaveProperty('conversation');
  expect(terminal).toMatchObject({ user: 'tester', via: 'cli' });
  expect(JSON.stringify(terminal)).not.toContain('hidden');
});
