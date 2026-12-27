import { expect, test } from 'bun:test';
import { accountHeader } from './accounts';
import { clientOriginHeader, decodeClientOrigin } from './client-origin';
import { chatKeyOperations } from './keys';
import { telegramInputs } from './schemas/telegram';
import {
  createStitchGramClient,
  createStitchGramKeyClient,
  createStitchGramTestClient,
  type StitchGramClientOptions,
  StitchGramError,
  telegramContract,
} from './sdk';
import { testAdminContract, testRunnerContract } from './testing';

const owner = { baseUrl: 'https://fixture.invalid/', token: 'operator-only' };
const runner = { ...owner, token: `tgt_${'a'.repeat(43)}` };
const chatToken = `tgk_${'b'.repeat(43)}`;
const actionKey = 'fixture-key';
const signature = 'sensitive fixture content';

test('audit and revoke accept only UUID grant identifiers', () => {
  const { audit, revoke } = testAdminContract.endpoints;
  for (const { input } of [audit, revoke]) {
    const id = crypto.randomUUID();
    expect(input.parse({ id })).toEqual({ id });
    expect(input.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
    expect(input.safeParse({ id: id.slice(1) }).success).toBe(false);
  }
});

test('each kind of key has its own client with contract-derived methods', () => {
  const trusted = createStitchGramClient(owner);
  const limited = createStitchGramTestClient(runner);
  expect(Object.keys(trusted)).toEqual([
    'account',
    'testAdmin',
    'keys',
    'key',
    'activity',
  ]);
  expect(Object.keys(limited)).toEqual(['test']);
  expect(Object.keys(trusted.account)).toEqual(Object.keys(telegramContract.endpoints));
  expect(Object.keys(trusted.testAdmin)).toEqual(
    Object.keys(testAdminContract.endpoints),
  );
  expect(Object.keys(limited.test)).toEqual(Object.keys(testRunnerContract.endpoints));
  const holder = createStitchGramKeyClient({ ...owner, token: chatToken });
  expect(Object.keys(holder)).toEqual(['account', 'key']);
  expect(Object.keys(holder.account)).toEqual(Object.keys(chatKeyOperations.endpoints));
  expect(Object.keys(holder.account)).not.toContain('callApi');
  for (const token of [owner.token, runner.token, 'tgk_short'])
    expect(() => createStitchGramKeyClient({ ...owner, token })).toThrow(StitchGramError);
  for (const token of [runner.token, chatToken, 'tgt_short', '', 'a\nb'])
    expect(() => createStitchGramClient({ ...owner, token })).toThrow(StitchGramError);
  for (const token of [owner.token, 'tgt_short', ''])
    expect(() => createStitchGramTestClient({ ...runner, token })).toThrow(
      StitchGramError,
    );
});

test('a caller label is validated, encoded and absent by default', async () => {
  const labels: (string | null)[] = [];
  const transport: StitchGramClientOptions['fetch'] = async (input, init) => {
    labels.push(new Request(input, init).headers.get(clientOriginHeader));
    return Response.json([]);
  };
  const client = { app: 'Łódź shop', session: 'desk:runner' };
  await createStitchGramClient({ ...owner, client, fetch: transport }).testAdmin.grants();
  await createStitchGramClient({ ...owner, fetch: transport }).testAdmin.grants();
  expect(decodeClientOrigin(labels[0] ?? null)).toEqual({ ...client, via: 'sdk' });
  expect(labels[1]).toBeNull();
  expect(() => createStitchGramClient({ ...owner, client: { app: '' } })).toThrow(
    StitchGramError,
  );
});

test('a client names its account on every call, and only when it has one', async () => {
  const names: (string | null)[] = [];
  const transport: StitchGramClientOptions['fetch'] = async (input, init) => {
    names.push(new Request(input, init).headers.get(accountHeader));
    return Response.json([]);
  };
  await createStitchGramClient({
    ...owner,
    account: 'work',
    fetch: transport,
  }).testAdmin.grants();
  await createStitchGramClient({ ...owner, fetch: transport }).testAdmin.grants();
  expect(names).toEqual(['work', null]);
  expect(() => createStitchGramClient({ ...owner, account: 'Work account' })).toThrow(
    StitchGramError,
  );
});

test('malformed origins and nonpositive deadlines fail without echoing the address', () => {
  for (const baseUrl of [
    'not an origin',
    'file:///etc/',
    'https://me:private@service.test/',
    'https://service.test/api',
    'https://service.test/?private',
    'https://service.test/#private',
  ]) {
    expect(() => createStitchGramClient({ ...owner, baseUrl })).toThrow(StitchGramError);
  }
  expect(() => createStitchGramClient({ ...owner, timeoutMs: 0 })).toThrow(
    StitchGramError,
  );
});

test('invalid requests fail locally, including JavaScript calls with missing confirmations', async () => {
  let dispatched = 0;
  const transport = async () => {
    dispatched++;
    return Response.json({});
  };
  const { account, testAdmin } = createStitchGramClient({ ...owner, fetch: transport });
  const limited = createStitchGramTestClient({ ...runner, fetch: transport });
  const invalid = { kind: 'input', code: 'STITCHGRAM_INVALID_INPUT', retryable: false };
  await expect(
    account.iterMessages({ channel: 'test', limit: 101 }),
  ).rejects.toMatchObject(invalid);
  await expect(
    // @ts-expect-error A caller must confirm this destructive operation.
    account.deleteMessages({ channel: 1, messageIds: [2] }),
  ).rejects.toMatchObject(invalid);
  // @ts-expect-error A scoped credential is never selected in an operator request.
  await expect(testAdmin.grants({ token: runner.token })).rejects.toMatchObject(invalid);
  await expect(
    limited.test.run({ actionKey: 'bad', action: { operation: 'history' } }),
  ).rejects.toMatchObject(invalid);
  expect(dispatched).toBe(0);
});

test("grant preparation sends normalized defaults once and preserves the caller's draft", async () => {
  const draft = Object.freeze({
    peer: '1234',
    botUsername: '@fixture_bot',
    project: 'fixture',
    task: 'example',
    subject: 'tester',
    effectsAcknowledged: true,
  });
  const bodies: unknown[] = [];
  const { testAdmin } = createStitchGramClient({
    ...owner,
    fetch: async (url, init) => {
      bodies.push(await new Request(url, init).json());
      return new Response(signature, { status: 503 });
    },
  });
  await expect(testAdmin.issue({ ...draft, botUsername: '@@' })).rejects.toMatchObject({
    kind: 'input',
  });
  await expect(
    testAdmin.issue(draft, { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ kind: 'aborted' });
  expect(bodies).toHaveLength(0);
  await expect(testAdmin.issue(draft)).rejects.toMatchObject({
    kind: 'http',
    status: 503,
  });
  expect(bodies).toEqual([
    {
      ...draft,
      botUsername: 'fixture_bot',
      durationMinutes: 30,
      maxReads: 100,
      maxWrites: 10,
      allowWrites: false,
      allowMedia: false,
    },
  ]);
  expect(draft.botUsername).toBe('@fixture_bot');
});

test('scoped operations carry the credential in headers and preserve receipts and nested blocks', async () => {
  const calls: Request[] = [];
  const fetch: StitchGramClientOptions['fetch'] = async (input, init) => {
    // Bun's Request.credentials reports "include" for all three modes.
    expect(init?.credentials).toBe('omit');
    const req = new Request(input, init);
    calls.push(req);
    if (req.url.endsWith('/receipt')) return Response.json({ receipt: null });
    return Response.json({
      actionKey,
      outcome: 'succeeded',
      messages: [
        {
          id: 1,
          date: 1,
          editDate: null,
          text: '',
          outbound: false,
          media: null,
          buttons: [],
          blocks: [{ kind: 'details', blocks: [{ kind: 'paragraph', text: 'line' }] }],
        },
      ],
    });
  };
  const api = createStitchGramTestClient({ ...runner, fetch }).test;
  const result = await api.run({ actionKey, action: { operation: 'history' } });
  const text: string | undefined = result.messages?.[0]?.blocks?.[0]?.blocks?.[0]?.text;
  expect(text).toBe('line');
  expect(await api.receipt({ actionKey })).toEqual({ receipt: null });
  expect(calls.map((r) => r.url)).toEqual([
    `${runner.baseUrl}test/run`,
    `${runner.baseUrl}test/receipt`,
  ]);
  for (const request of calls) {
    expect(request.headers.get('authorization')).toBe(`Bearer ${runner.token}`);
    expect(request.redirect).toBe('error');
    expect(request.headers.get('content-type')).toBe('application/json');
    expect(request.method).toBe('POST');
  }
  expect(await calls[0]?.json()).toEqual({
    actionKey,
    action: { operation: 'history', limit: 20 },
  });
  expect(await calls[1]?.json()).toEqual({ actionKey });
});

test('a successful HTTP status cannot hide invalid JSON or a malformed output', async () => {
  for (const response of [
    new Response(signature),
    Response.json({ ok: true, messages: [] }),
  ]) {
    const api = createStitchGramClient({ ...owner, fetch: async () => response });
    await expect(api.account.iterMessages({ channel: 'fixture' })).rejects.toMatchObject({
      kind: 'output',
      retryable: false,
    });
  }
});

test('a failed write is never retried and does not disclose upstream text', async () => {
  for (const [status, code] of new Map([
    [403, 'GRANT_REFUSED'],
    [503, 'STITCHGRAM_HTTP_ERROR'],
  ])) {
    let count = 0;
    const api = createStitchGramTestClient({
      ...runner,
      fetch: async () => {
        count++;
        return Response.json(
          { error: { code: 'GRANT_REFUSED', message: signature } },
          { status },
        );
      },
    });
    const write = api.test.run({
      actionKey,
      action: { operation: 'send', text: 'sample' },
    });
    await expect(write).rejects.toMatchObject({
      kind: 'http',
      status,
      code,
      retryable: false,
    });
    await expect(write).rejects.toThrow(StitchGramError);
    await write.catch((error) =>
      expect(JSON.stringify(error) + String(error)).not.toContain(signature),
    );
    expect(count).toBe(1);
  }
});

test('a write that waits for the owner gives its approval ID and nothing else', async () => {
  const approvalId = '3f0c2f0e-7a0b-4a7f-9a56-1d2e3c4b5a69';
  const respond = (details: unknown) =>
    createStitchGramKeyClient({
      ...owner,
      token: chatToken,
      fetch: async () =>
        Response.json(
          { error: { code: 'APPROVAL_REQUIRED', message: 'private', details } },
          { status: 403 },
        ),
    }).account.sendMessage({ channel: '42', message: 'Hello' });
  await expect(respond({ approvalId, title: 'private' })).rejects.toMatchObject({
    code: 'APPROVAL_REQUIRED',
    status: 403,
    approvalId,
  });
  const odd = await respond({ approvalId: 'private text' }).catch(
    (error: unknown) => error,
  );
  expect(odd).toMatchObject({ code: 'APPROVAL_REQUIRED' });
  expect(JSON.stringify(odd)).not.toContain('private');
});

test('a requested pause and a refusal before dispatch reach the caller', async () => {
  const answer = (status: number, error: object) =>
    createStitchGramClient({
      ...owner,
      fetch: async () =>
        Response.json({ error: { message: signature, ...error } }, { status }),
    }).account.sendMessage({ channel: 'fixture', message: 'sample' });
  await expect(
    answer(429, {
      code: 'TELEGRAM_RETRY_AFTER',
      details: { retryAfterMs: 42_000, note: signature },
    }),
  ).rejects.toMatchObject({
    kind: 'http',
    status: 429,
    code: 'TELEGRAM_RETRY_AFTER',
    retryAfterMs: 42_000,
  });
  for (const code of [
    'TELEGRAM_UNAVAILABLE',
    'APPLICATION_NOT_ACCEPTING',
    'ACCOUNT_NOT_READY',
  ])
    await expect(answer(503, { code })).rejects.toMatchObject({
      kind: 'http',
      status: 503,
      code,
    });
  // A malformed pause, or a pause on another status, is not passed on.
  for (const [status, details] of [
    [429, { retryAfterMs: signature }],
    [429, undefined],
    [400, { retryAfterMs: 1 }],
  ] as const) {
    const error = await answer(status, { code: 'TELEGRAM_RETRY_AFTER', details }).catch(
      (value) => value,
    );
    expect(error).toBeInstanceOf(StitchGramError);
    expect(error).not.toHaveProperty('retryAfterMs', expect.anything());
    expect(JSON.stringify(error)).not.toContain(signature);
  }
  await expect(answer(500, { code: 'TELEGRAM_UNAVAILABLE' })).rejects.toMatchObject({
    code: 'STITCHGRAM_HTTP_ERROR',
  });
});

test("a refusal carries Telegram's reason only as a code", async () => {
  const refuse = (details: unknown) =>
    createStitchGramClient({
      ...owner,
      fetch: async () =>
        Response.json(
          { error: { code: 'TELEGRAM_READ_REFUSED', message: signature, details } },
          { status: 400 },
        ),
    })
      .account.listMembers({ channel: 'sample' })
      .catch((error: unknown) => error);
  expect(await refuse({ reason: 'CHAT_ADMIN_REQUIRED' })).toMatchObject({
    code: 'TELEGRAM_READ_REFUSED',
    reason: 'CHAT_ADMIN_REQUIRED',
  });
  const other = await refuse({ reason: signature });
  expect(other).toMatchObject({ code: 'TELEGRAM_READ_REFUSED' });
  expect(other).not.toHaveProperty('reason', expect.anything());
  expect(JSON.stringify(other)).not.toContain(signature);
});

test('an input error names the rejected fields and never their values', async () => {
  const { account } = createStitchGramClient({
    ...owner,
    fetch: async () => {
      throw new Error('Unexpected request');
    },
  });
  const error = await account
    .iterMessages({ channel: 'fixture', limit: 500 })
    .catch((value) => value);
  expect(error).toMatchObject({ kind: 'input', fields: ['limit'] });
  const extra = Object.assign(
    { channel: 'fixture', limit: -1 },
    { [signature]: signature },
  );
  const hidden = await account.iterMessages(extra).catch((value) => value);
  expect(hidden).toMatchObject({ kind: 'input', fields: ['limit'] });
  expect(JSON.stringify(hidden)).not.toContain(signature);
});

test('only well-formed refusal codes escape the HTTP boundary', async () => {
  for (const response of [
    new Response(signature, { status: 401 }),
    Response.json({ error: { code: signature, message: signature } }, { status: 422 }),
    Response.json(
      { error: { code: 'GRANT_REFUSED', message: signature } },
      { status: 502 },
    ),
    new Response(null, { status: 304 }),
  ]) {
    const api = createStitchGramClient({ ...owner, fetch: async () => response });
    const call = api.testAdmin.grants();
    await expect(call).rejects.toThrow(StitchGramError);
    await expect(call).rejects.toMatchObject({
      kind: 'http',
      status: response.status,
      code: 'STITCHGRAM_HTTP_ERROR',
      retryable: false,
    });
    await call.catch((error) => {
      expect(error.cause).toBeUndefined();
      expect(JSON.stringify(error) + String(error)).not.toContain(signature);
    });
  }
});

test('gateway failures cancel the response stream without reading its body', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      cancel() {
        cancelled = true;
      },
      pull(controller) {
        controller.error(new Error('Unexpected gateway body read'));
      },
    },
    { highWaterMark: 0 },
  );
  const api = createStitchGramClient({
    ...owner,
    fetch: async () => new Response(body, { status: 503 }),
  });
  await expect(api.testAdmin.grants()).rejects.toMatchObject({
    kind: 'http',
    status: 503,
  });
  expect(cancelled).toBe(true);
});

test('a lost response never causes a second dispatch or an invented action result', async () => {
  let count = 0;
  const api = createStitchGramTestClient({
    ...runner,
    fetch: async () => {
      count++;
      throw new Error(signature);
    },
  });
  await expect(
    api.test.run({ actionKey, action: { operation: 'send', text: 'sample' } }),
  ).rejects.toMatchObject({ kind: 'transport', retryable: false });
  expect(count).toBe(1);
  const other = createStitchGramTestClient({
    ...runner,
    fetch: async () => Response.json({ actionKey, outcome: 'unknown' }),
  });
  expect(
    await other.test.run({ actionKey, action: { operation: 'send', text: 'sample' } }),
  ).toEqual({ actionKey, outcome: 'unknown' });
});

test('timeouts and cancellation are per request, including empty payloads', async () => {
  let dispatched = 0;
  const entered = Promise.withResolvers<void>();
  const api = createStitchGramClient({
    ...owner,
    timeoutMs: 100,
    fetch: async (_url, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error('Missing signal');
      dispatched++;
      if (dispatched === 3) return Response.json([]);
      entered.resolve();
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  await expect(
    api.account.iterDialogs({}, { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ kind: 'aborted' });
  expect(dispatched).toBe(0);
  const cancel = new AbortController();
  const first = api.testAdmin.grants({}, { signal: cancel.signal });
  await entered.promise;
  cancel.abort();
  await expect(first).rejects.toMatchObject({ kind: 'aborted' });
  await expect(api.account.iterMessages({ channel: 1 })).rejects.toMatchObject({
    kind: 'timeout',
  });
  expect(await api.testAdmin.grants()).toEqual([]);
  expect(dispatched).toBe(3);
});

test("waiting for a message outlives the client's own timeout", async () => {
  const answers: Record<string, unknown> = {
    waitForMessage: { ok: true, message: null },
    getMe: {
      ok: true,
      id: '1',
      name: 'Owner',
      username: null,
      bot: false,
      premium: false,
    },
  };
  const api = createStitchGramClient({
    ...owner,
    timeoutMs: 20,
    fetch: async (url, init) => {
      await Bun.sleep(60);
      init?.signal?.throwIfAborted();
      return Response.json(answers[new URL(String(url)).pathname.slice(1)]);
    },
  });
  expect(await api.account.waitForMessage({ channel: 'sample' })).toEqual({
    ok: true,
    message: null,
  });
  await expect(api.account.getMe()).rejects.toMatchObject({ kind: 'timeout' });
  expect(telegramContract.endpoints.waitForMessage.timeout).toBeGreaterThan(60_000);
});

test('a redirect cannot forward operator credentials to a second path', async () => {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path !== '/test-admin/grants') return Response.json([]);
      expect(request.headers.get('authorization')).toBe(`Bearer ${owner.token}`);
      expect(request.headers.get('content-type')).toBe('application/json');
      expect(await request.json()).toEqual({});
      return Response.redirect(new URL('/other', request.url), 307);
    },
  });
  try {
    const c = createStitchGramClient({ ...owner, baseUrl: server.url.origin });
    await expect(c.testAdmin.grants()).rejects.toMatchObject({ kind: 'transport' });
    expect(paths).toEqual(['/test-admin/grants']);
  } finally {
    await server.stop(true);
  }
});

test('every account operation takes a purpose, and a time without an offset gets an example', () => {
  for (const [name, schema] of Object.entries(telegramInputs))
    expect([name, 'purpose' in schema.shape]).toEqual([name, true]);
  const { purpose } = telegramInputs.sendFile.parse({
    channel: 'me',
    file: '/a',
    purpose: ' Show the plan ',
  });
  expect(purpose).toBe('Show the plan');
  const history = (since: string) =>
    telegramInputs.iterMessages.safeParse({ channel: 'me', since });
  expect(history('2026-05-31T09:00:00+02:00').success).toBe(true);
  expect(history('2026-05-31').error?.issues[0]?.message).toContain(
    'such as 2026-05-31T09:00:00+02:00',
  );
});
