import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { telegramContract, telegramOutputs, testAdminContract } from '@stitchgram/shared';
import type { ArchiveSource } from '@stitchgram/shared/archive';
import { createContractFactory } from 'stitchkit/contract';
import { createServer, implement } from 'stitchkit/server';
import { z } from 'zod';
import { archiveChannel } from '../src/archive/service';
import { ArchiveStore } from '../src/archive/store';
import { profileStore } from '../src/cli/profile';
import { createTelegramApplication } from '../src/core/application';
import { telegramSurface } from '../src/server/surface';
import { operationInvoker } from '../src/service/invoke';
import { TestStore } from '../src/testing/store';

const errorSchema = z.object({ error: z.string(), retryable: z.boolean() });
const { defineContract } = createContractFactory().configure({
  toolExposure: { default: ['HTTP'] },
});
const archiveContract = defineContract(
  { prefix: '', scope: 'account' },
  {
    archiveChannel: telegramContract.endpoints.archiveChannel,
  },
);
const binary = resolve(import.meta.dir, '../../../dist/stitchgram');

test('compiled CLI issues finite and permanent grants and rejects invalid acknowledgment', async () => {
  const store = new TestStore(':memory:', () => 1_700_000_000_000);
  const secret = 'fixture-owner-secret';
  const name = `test-${crypto.randomUUID()}`;
  const owner = implement(testAdminContract, {
    grants: () => store.list(),
    update: ({ input }) => store.update(input),
    issue: ({ input }) => store.issue(input, '42', 'Fixture bot', 1),
    revoke: ({ input }) => store.revoke(input.id, input.operator),
    audit: ({ input }) => store.audit(input.id),
  });
  const surface = telegramSurface(owner, secret, () => ({}));
  const server = createServer({ hostname: '127.0.0.1', port: 0, ...surface.config });
  let profilePath: string | undefined;
  async function issue(peer: string[], flags: string[]) {
    const child = Bun.spawn(
      [
        binary,
        'issue_test_admin',
        '--profile',
        name,
        '--json',
        ...peer,
        '--subject',
        'runner',
        '--project',
        'acme/shop',
        '--task',
        'fixture',
        ...flags,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(stderr).not.toContain(secret);
    if (code === 0) expect(stderr).toBe('');
    return { output: stdout || stderr, code };
  }
  try {
    profilePath = profileStore().write(name, {
      url: server.url,
      token: secret,
      timeoutMs: 5000,
    });
    const permanent = await issue(
      ['--peer', '123'],
      [
        '--durationMinutes:=null',
        '--maxReads:=null',
        '--maxWrites:=null',
        '--effectsAcknowledged',
        'true',
      ],
    );
    expect(permanent.code).toBe(0);
    const parsed = testAdminContract.endpoints.issue.output.parse(
      JSON.parse(permanent.output),
    );
    expect(parsed.grant).toMatchObject({
      expiresAt: null,
      maxReads: null,
      maxWrites: null,
    });
    const finite = await issue(
      ['--peer', '124'],
      [
        '--durationMinutes',
        '15',
        '--maxReads',
        '7',
        '--maxWrites',
        '3',
        '--effectsAcknowledged',
        'true',
      ],
    );
    expect(finite.code).toBe(0);
    const { grant } = testAdminContract.endpoints.issue.output.parse(
      JSON.parse(finite.output),
    );
    expect(grant).toMatchObject({ maxReads: 7, maxWrites: 3 });
    expect(grant.expiresAt).toBe(grant.createdAt + 15 * 60_000);
    const defaults = await issue(['--peer', '125'], ['--effectsAcknowledged', 'true']);
    expect(defaults.code).toBe(0);
    const defaultGrant = testAdminContract.endpoints.issue.output.parse(
      JSON.parse(defaults.output),
    ).grant;
    expect(defaultGrant).toMatchObject({ maxReads: 100, maxWrites: 10 });
    expect(defaultGrant.expiresAt).toBe(defaultGrant.createdAt + 30 * 60_000);
    for (const [peer, flags] of [
      [
        ['--peer', '126'],
        ['--effectsAcknowledged', 'false'],
      ],
      [['--peer', '127'], []],
      [
        ['--peer', '128'],
        ['--durationMinutes', '', '--effectsAcknowledged', 'true'],
      ],
      [['--peer:=null'], ['--effectsAcknowledged', 'true']],
    ] as const) {
      const denied = await issue([...peer], [...flags]);
      expect(denied.code).not.toBe(0);
      expect(denied.output).not.toContain(parsed.token);
    }
    expect(store.list()).toHaveLength(3);
  } finally {
    await server.shutdown({ gracePeriodMs: 500, forceTimeoutMs: 500 });
    await surface.close();
    store.close();
    if (profilePath) await rm(profilePath);
  }
}, 15_000);

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('transport fixture deadline exceeded');
    await Bun.sleep(5);
  }
}

for (const mode of ['SIGTERM', 'timeout', 'MCP'])
  test(`actual ${mode === 'MCP' ? 'MCP cancellation' : `compiled CLI ${mode}`} aborts origin HTTP and cooperative archive, releases lock/permit and resumes checkpoint`, async () => {
    expect(existsSync(binary)).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), 'stitchgram-caller-abort-'));
    let url = '';
    let entered = false;
    let originAborted = false;
    let profilePath: string | undefined;
    const name = `test-${crypto.randomUUID()}`;
    const source: ArchiveSource = {
      channel: '-100123',
      title: 'Fixture channel',
      async page() {
        return { messages: [], total: 0 };
      },
      async download() {
        throw new Error('unexpected fixture download');
      },
    };
    const { app, admission } = createTelegramApplication({
      connect: async () => ({ async destroy() {} }),
      listen(_client, run) {
        const invoke = operationInvoker(run);
        const service = implement(archiveContract, {
          archiveChannel: (ctx) =>
            invoke(
              'archiveChannel',
              telegramOutputs.archiveChannel,
              async (signal) => {
                const result = await archiveChannel(
                  {
                    ...source,
                    async page() {
                      entered = true;
                      await new Promise<void>((resolve) => {
                        if (signal.aborted) resolve();
                        else
                          signal.addEventListener('abort', () => resolve(), {
                            once: true,
                          });
                      });
                      originAborted = signal.aborted;
                      signal.throwIfAborted();
                      return { messages: [], total: 0 };
                    },
                  },
                  ctx.input,
                  signal,
                );
                return { ok: true, ...result };
              },
              ctx.signal ?? ctx.req?.signal,
            ),
        });
        const surface = telegramSurface(service, 'fixture-secret', () => ({}));
        const server = createServer({
          hostname: '127.0.0.1',
          port: 0,
          ...surface.config,
        });
        url = server.url;
        return {
          ...server,
          async shutdown(options) {
            try {
              return await server.shutdown(options);
            } finally {
              await surface.close();
            }
          },
        };
      },
    });
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      await app.start();
      if (mode === 'MCP') {
        const controller = new AbortController();
        const pending = fetch(`${url}/mcp`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'content-type': 'application/json',
            accept: 'application/json,text/event-stream',
            'mcp-protocol-version': '2025-11-25',
            authorization: 'Bearer fixture-secret',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'archiveChannel',
              arguments: { channel: source.channel, dir },
            },
          }),
        });
        const failed = pending
          .then((response) => response.text())
          .catch((error: unknown) => error);
        await until(() => entered);
        expect(admission.getSnapshot().active).toBe(1);
        controller.abort();
        expect(await failed).toBeInstanceOf(Error);
      } else {
        profilePath = profileStore().write(name, {
          url,
          token: 'fixture-secret',
          timeoutMs: mode === 'SIGTERM' ? 10_000 : 500,
        });
        const running = Bun.spawn(
          [
            binary,
            'archiveChannel',
            '--channel',
            '-100123',
            '--dir',
            dir,
            '--profile',
            name,
            '--json',
          ],
          { stdout: 'pipe', stderr: 'pipe' },
        );
        child = running;
        const stdout = new Response(running.stdout).text();
        const stderr = new Response(running.stderr).text();
        await until(() => entered);
        expect(admission.getSnapshot().active).toBe(1);
        expect(existsSync(join(dir, '.archive.lock'))).toBe(true);
        if (mode === 'SIGTERM') child.kill('SIGTERM');
        const exit = await child.exited;
        if (mode === 'SIGTERM') expect(exit).toBe(130);
        else expect(exit).not.toBe(130);
        const output = `${await stdout}\n${await stderr}`;
        expect(output).toContain(
          mode === 'SIGTERM' ? 'REQUEST_ABORTED' : 'REQUEST_TIMEOUT',
        );
        expect(output).not.toContain('fixture-secret');
        expect(errorSchema.parse(JSON.parse(output.trim())).retryable).toBe(false);
      }
      await until(() => originAborted && admission.getSnapshot().active === 0);
      expect(existsSync(join(dir, '.archive.lock'))).toBe(false);
      expect(await new ArchiveStore(dir).checkpoint()).toMatchObject({
        historyExhausted: false,
        messageIds: [],
      });
      const resumed = await archiveChannel(source, {
        channel: source.channel,
        dir,
      });
      expect(resumed).toMatchObject({
        complete: true,
        historyExhausted: true,
        messages: 0,
        errors: [],
      });
    } finally {
      if (child && child.exitCode === null) child.kill('SIGKILL');
      await app.shutdown({ gracePeriodMs: 500, forceTimeoutMs: 500 });
      if (profilePath) await rm(profilePath);
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);

test('the CLI, HTTP and MCP return the same message', async () => {
  const contract = defineContract(
    { prefix: '', scope: 'account' },
    { getMessages: telegramContract.endpoints.getMessages },
  );
  const answer = telegramOutputs.getMessages.parse({
    ok: true,
    messages: [
      {
        id: 12,
        date: '2026-05-31T07:00:00.000Z',
        author: { id: '501', name: 'Nina', username: null, kind: 'person' },
        topic: { id: 3, title: 'Plans' },
        replyTo: {
          messageId: 11,
          author: { id: '502', name: 'Sam', username: 'sam_example', kind: 'person' },
        },
        forwardedFrom: { id: null, name: 'Hidden', username: null, kind: null },
        action: null,
        text: 'See you at ten',
        hasMedia: false,
        mediaType: null,
        groupedId: null,
        entities: [],
        reactions: null,
        observedAt: '2026-05-31T07:00:01.000Z',
      },
    ],
  });
  const secret = 'fixture-owner-secret';
  const service = implement(contract, { getMessages: () => answer });
  const surface = telegramSurface(service, secret, () => ({}));
  const server = createServer({ hostname: '127.0.0.1', port: 0, ...surface.config });
  const name = `test-${crypto.randomUUID()}`;
  const profile = profileStore().write(name, {
    url: server.url,
    token: secret,
    timeoutMs: 5000,
  });
  const post = async (path: string, body: object) =>
    (
      await fetch(new URL(path, server.url), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${secret}`,
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify(body),
      })
    ).text();
  try {
    const input = { channel: 501, messageIds: [12] };
    const child = Bun.spawn(
      [
        binary,
        ...['getMessages', '--channel', '501', '--messageIds', '12'],
        ...['--profile', name, '--json'],
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout)).toEqual(answer);
    expect(JSON.parse(await post('/getMessages', input))).toEqual(answer);
    const called = await post('/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'getMessages', arguments: input },
    });
    const { result } = z
      .object({ result: z.object({ structuredContent: z.unknown() }) })
      .parse(JSON.parse(called.replace(/^[\s\S]*?data: /, '')));
    expect(result.structuredContent).toEqual(answer);
  } finally {
    await rm(profile, { force: true });
    await server.shutdown({ gracePeriodMs: 500, forceTimeoutMs: 500 });
    await surface.close();
  }
});
