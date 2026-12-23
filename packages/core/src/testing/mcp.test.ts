import { expect, test } from 'bun:test';
import { createHandler } from 'stitchkit/server';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { telegramSurface } from '../server/surface';
import { telegramService } from '../service/telegram';
import { testingServices } from './service';
import { TestStore } from './store';

test('actual MCP scope refuses account management and broad methods before SDK', async () => {
  const store = new TestStore(':memory:');
  const grantInput = {
    peer: '123',
    subject: 'fixture',
    project: 'acme/shop',
    task: 'test',
    durationMinutes: 1,
    maxReads: 1,
    maxWrites: 1,
    allowWrites: false,
    allowMedia: false,
    effectsAcknowledged: true as const,
  };
  const { token, grant } = store.issue(
    { ...grantInput, allowWrites: true },
    '42',
    'fixture',
    1,
  );
  const other = store.issue({ ...grantInput, peer: '124' }, '42', 'other fixture', 1);
  store.reserve(grant.id, 'used-read-quota', { operation: 'history' });
  store.finish(grant.id, {
    actionKey: 'used-read-quota',
    outcome: 'succeeded',
    messages: [],
  });
  const actionKey = 'saved-fixture-click';
  store.reserve(grant.id, actionKey, {
    operation: 'click',
    messageId: 9,
    pressIntent: '2'.repeat(64),
  });
  store.finish(grant.id, {
    actionKey,
    outcome: 'succeeded',
    navigation: { url: 'https://example.test/private' },
  });
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  let effects = 0;
  client.invoke = async () => {
    effects++;
    throw new Error('must not reach SDK');
  };
  const surface = telegramSurface(
    telegramService(client, async (work) => work(new AbortController().signal)),
    'owner-fixture',
    () => ({}),
    {
      ...testingServices(client, store),
      resolve: { bot: (t) => store.resolve(t) },
    },
  );
  const handler = createHandler(surface.config);
  async function rpc(name: string, args: unknown, credential = token) {
    const r = await handler(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${credential}`,
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      }),
    );
    return await r.text();
  }
  async function receipt(credential: string) {
    return handler(
      new Request('http://localhost/test/receipt', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${credential}`,
        },
        body: JSON.stringify({ actionKey }),
      }),
    );
  }
  try {
    const http = await handler(
      new Request('http://localhost/test/status', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: '{}',
      }),
    );
    expect(http.status).toBe(200);
    expect(await http.text()).toContain('fixture');
    // A tool of another kind of key does not exist in this list, and its HTTP path refuses the key.
    for (const [tool, path, credential] of [
      ['iterDialogs', '/iterDialogs', token],
      ['grants_test_admin', '/test-admin/grants', token],
      ['status_test', '/test/status', 'owner-fixture'],
    ] as const) {
      expect(await rpc(tool, {}, credential)).toContain('not found');
      const refused = await handler(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${credential}`,
          },
          body: '{}',
        }),
      );
      expect(refused.status).toBe(403);
    }
    expect(effects).toBe(0);
    const status = await rpc('status_test', {});
    expect(status).toContain('fixture');
    expect(status).not.toContain(token);
    const saved = await rpc('receipt_test', { actionKey });
    expect(saved).toContain('PAYLOAD_NOT_RETAINED');
    expect(saved).toContain(actionKey);
    expect(saved).not.toMatch(/example\.test|owner-fixture|tgt_/);
    const own = await receipt(token);
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({
      receipt: { actionKey, code: 'PAYLOAD_NOT_RETAINED' },
    });
    expect(await (await receipt(other.token)).json()).toEqual({ receipt: null });
    expect((await receipt('owner-fixture')).status).toBe(403);
    expect(effects).toBe(0);
    store.revoke(grant.id);
    expect((await receipt(token)).status).toBe(401);
  } finally {
    await surface.close();
    store.close();
  }
});
