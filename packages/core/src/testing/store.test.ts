import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testGrantInput } from '@stitchgram/shared';
import { TEXT_KEPT, TestStore } from './store';

const input = {
  peer: '123',
  subject: 'runner-a',
  project: 'acme/shop',
  task: 'test checkout',
  durationMinutes: 1,
  maxReads: 2,
  maxWrites: 1,
  allowWrites: true,
  allowMedia: false,
  effectsAcknowledged: true as const,
};
test('grant expiry, revocation, exclusive peer, idempotency and quotas are durable decisions', () => {
  let now = 1000;
  const s = new TestStore(':memory:', () => now);
  const { grant, token } = s.issue(input, '42', 'testbot', 10);
  expect(s.resolve(token)).toBe(grant.id);
  expect(s.resolve('tgt_wrong')).toBeNull();
  expect(() => s.issue(input, '42', 'testbot', 10)).toThrow('BOT_ALREADY_LEASED');
  expect(s.reserve(grant.id, 'action-001', { operation: 'send' }).existing).toBeNull();
  s.finish(grant.id, { actionKey: 'action-001', outcome: 'unknown' });
  expect(s.reserve(grant.id, 'action-001', { operation: 'send' }).existing?.outcome).toBe(
    'unknown',
  );
  expect(() => s.reserve(grant.id, 'action-001', { operation: 'click' })).toThrow(
    'ACTION_KEY_CONFLICT',
  );
  expect(() => s.reserve(grant.id, 'action-002', { operation: 'send' })).toThrow(
    'QUOTA_EXHAUSTED',
  );
  expect(s.get(grant.id).writes).toBe(1);
  now += 60000;
  expect(s.resolve(token)).toBeNull();
  expect(() => s.current(grant.id)).toThrow('GRANT_EXPIRED');
  const next = s.issue(input, '42', 'testbot', 10);
  s.revoke(next.grant.id);
  expect(s.resolve(next.token)).toBeNull();
  expect(() => s.reserve(next.grant.id, 'action-003', { operation: 'history' })).toThrow(
    'GRANT_REVOKED',
  );
  s.close();
});

test('file-backed restart preserves quota, revocation and unknown interrupted action', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tg-test-store-'));
  const file = join(dir, 'state.sqlite');
  try {
    let s = new TestStore(file);
    const g = s.issue(input, '42', 'fixture', 10);
    s.reserve(g.grant.id, 'action-001', { operation: 'send' });
    const click = { operation: 'click', messageId: 12, pressIntent: 'a'.repeat(64) };
    const other = s.issue({ ...input, peer: '124' }, '42', 'another fixture', 10);
    s.reserve(other.grant.id, 'click-001', click);
    s.close();
    s = new TestStore(file);
    expect(s.resolve(g.token)).toBe(g.grant.id);
    expect(s.get(g.grant.id).writes).toBe(1);
    expect(s.receipt(g.grant.id, 'click-001')).toEqual({ receipt: null });
    expect(s.receipt(other.grant.id, 'click-001')).toMatchObject({
      receipt: {
        outcome: 'unknown',
        code: 'PROCESS_INTERRUPTED',
        press: { intent: click.pressIntent, messageId: 12 },
      },
    });
    expect(
      s.reserve(g.grant.id, 'action-001', { operation: 'send' }).existing?.outcome,
    ).toBe('unknown');
    s.revoke(g.grant.id, 'operator-a');
    const stamp = s.get(g.grant.id).revokedAt;
    s.revoke(g.grant.id, 'operator-b');
    expect(s.get(g.grant.id).revokedAt).toBe(stamp);
    expect(s.get(g.grant.id).revokedBy).toBe('operator-a');
    expect(
      s.audit(g.grant.id).filter((a) => a.operation === 'grant.revoke'),
    ).toHaveLength(1);
    s.close();
    s = new TestStore(file);
    expect(s.resolve(g.token)).toBeNull();
    s.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('scoped receipt reads the original press with exhausted quotas and binds a reused key', () => {
  const store = new TestStore(':memory:');
  const { grant } = store.issue({ ...input, maxReads: 1 }, '42', 'fixture', 10);
  const click = {
    operation: 'click',
    pressIntent: 'b'.repeat(64),
    messageId: 12,
    fingerprint: 'a'.repeat(64),
  };
  try {
    store.reserve(grant.id, 'read-001', { operation: 'history' });
    store.reserve(grant.id, 'press-001', click);
    expect(store.receipt(grant.id, 'press-001')).toMatchObject({
      receipt: {
        operation: 'click',
        outcome: 'running',
        press: { intent: click.pressIntent, messageId: 12 },
      },
    });
    store.finish(grant.id, {
      actionKey: 'press-001',
      outcome: 'succeeded',
      navigation: { url: 'https://example.com/?token=fixture' },
    });
    const received = store.receipt(grant.id, 'press-001').receipt;
    expect(received).toMatchObject({
      operation: 'click',
      outcome: 'succeeded',
      code: 'PAYLOAD_NOT_RETAINED',
      press: { intent: click.pressIntent, messageId: 12 },
    });
    expect(received).not.toHaveProperty('navigation');
    const changedTarget = { ...click, messageId: 15, fingerprint: 'c'.repeat(64) };
    expect(
      store.reserve(grant.id, 'press-001', changedTarget).existing?.press?.messageId,
    ).toBe(12);
    expect(() =>
      store.reserve(grant.id, 'press-001', { ...click, pressIntent: 'd'.repeat(64) }),
    ).toThrow('ACTION_KEY_CONFLICT');
    expect(store.get(grant.id)).toMatchObject({ reads: 1, writes: 1 });
    store.revoke(grant.id);
    expect(() => store.receipt(grant.id, 'press-001')).toThrow('GRANT_REVOKED');
  } finally {
    store.close();
  }
});

test('explicit permanent grant survives years and restart, remains exclusive and revocable; omitted values remain bounded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tg-permanent-'));
  const file = join(dir, 'state.sqlite');
  let now = 1000;
  let s = new TestStore(file, () => now);
  try {
    const draft = testGrantInput.parse({
      ...input,
      durationMinutes: null,
      maxReads: null,
      maxWrites: null,
    });
    const g = s.issue(draft, '42', 'fixture', 10);
    expect(g.grant.expiresAt).toBeNull();
    now += 100 * 365 * 86400000;
    s.close();
    s = new TestStore(file, () => now);
    expect(s.resolve(g.token)).toBe(g.grant.id);
    expect(() => s.issue(input, '42', 'fixture', 10)).toThrow('BOT_ALREADY_LEASED');
    for (let i = 0; i < 1100; i++)
      s.reserve(g.grant.id, `send-${i}`, { operation: 'send' });
    expect(s.get(g.grant.id).writes).toBe(1100);
    s.revoke(g.grant.id, 'fixture owner');
    expect(s.resolve(g.token)).toBeNull();
    expect(() => s.reserve(g.grant.id, 'after-revoke', { operation: 'send' })).toThrow(
      'GRANT_REVOKED',
    );
    const { durationMinutes: _, maxReads: __, maxWrites: ___, ...omitted } = input;
    const defaults = testGrantInput.parse(omitted);
    expect([defaults.durationMinutes, defaults.maxReads, defaults.maxWrites]).toEqual([
      30, 100, 10,
    ]);
    expect(testGrantInput.safeParse({ ...omitted, durationMinutes: 0 }).success).toBe(
      false,
    );
  } finally {
    s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('media and magic links are not retained; read cache is bounded and write dedupe survives pruning', () => {
  const s = new TestStore(':memory:');
  const g = s.issue(
    { ...input, maxReads: null, maxWrites: null, allowMedia: true },
    '42',
    'fixture',
    10,
  );
  try {
    s.reserve(g.grant.id, 'click-link', { operation: 'click' });
    const first = {
      actionKey: 'click-link',
      outcome: 'succeeded',
      navigation: { url: 'https://example.com/auth?token=secret' },
    } satisfies Parameters<TestStore['finish']>[1];
    expect(s.finish(g.grant.id, first).navigation).toBeDefined();
    expect(s.reserve(g.grant.id, 'click-link', { operation: 'click' }).existing).toEqual({
      actionKey: 'click-link',
      outcome: 'succeeded',
      code: 'PAYLOAD_NOT_RETAINED',
    });
    for (let i = 0; i < 220; i++) {
      const actionKey = `read-${i}`;
      s.reserve(g.grant.id, actionKey, { operation: 'media' });
      s.finish(g.grant.id, {
        actionKey,
        outcome: 'succeeded',
        media: { mime: 'image/jpeg', base64: 'private-bytes' },
      });
    }
    expect(
      s.reserve(g.grant.id, 'read-219', { operation: 'media' }).existing?.media,
    ).toBeUndefined();
    expect(s.reserve(g.grant.id, 'read-0', { operation: 'media' }).existing).toBeNull();
    expect(
      s.reserve(g.grant.id, 'click-link', { operation: 'click' }).existing?.code,
    ).toBe('PAYLOAD_NOT_RETAINED');
    expect(JSON.stringify(s.audit(g.grant.id))).not.toMatch(/private-bytes|token=secret/);
  } finally {
    s.close();
  }
});

test('a changed grant keeps its key, holder and use', () => {
  let now = 1_000;
  const store = new TestStore(':memory:', () => now);
  const { grant, token } = store.issue(
    {
      ...input,
      durationMinutes: null,
      maxReads: null,
      maxWrites: null,
      allowWrites: true,
    },
    '42',
    'Bot',
    0,
  );
  expect(store.overview()[0]?.lastUsedAt).toBeNull();
  now = 5_000;
  store.reserve(grant.id, 'action-0001', { operation: 'send' });
  expect(store.overview()[0]?.lastUsedAt).toBe(5_000);
  const day = store.update({
    id: grant.id,
    durationMinutes: 1_440,
    maxWrites: 1,
    effectsAcknowledged: true,
  });
  expect(day).toMatchObject({
    expiresAt: 5_000 + 86_400_000,
    maxWrites: 1,
    maxReads: null,
    writes: 1,
    allowWrites: true,
    subject: grant.subject,
    peer: grant.peer,
  });
  expect(store.resolve(token)).toBe(grant.id);
  expect(() => store.reserve(grant.id, 'action-0002', { operation: 'send' })).toThrow(
    'QUOTA_EXHAUSTED',
  );
  store.update({
    id: grant.id,
    maxWrites: null,
    allowWrites: false,
    effectsAcknowledged: true,
  });
  expect(() => store.reserve(grant.id, 'action-0002', { operation: 'send' })).toThrow(
    'WRITES_DISABLED',
  );
  expect(store.get(grant.id).expiresAt).toBe(5_000 + 86_400_000);
  expect(
    store.audit(grant.id).filter(({ operation }) => operation === 'grant.update'),
  ).toHaveLength(2);
  now += 86_400_000;
  expect(() =>
    store.update({ id: grant.id, durationMinutes: null, effectsAcknowledged: true }),
  ).toThrow('GRANT_EXPIRED');
  const next = store.issue(input, '42', 'Bot', 0).grant;
  store.revoke(next.id);
  expect(() =>
    store.update({ id: next.id, durationMinutes: null, effectsAcknowledged: true }),
  ).toThrow('GRANT_REVOKED');
  store.close();
});

test('a grant can last a year at most, or until it is revoked', () => {
  const lasts = (durationMinutes: number | null) =>
    testGrantInput.safeParse({ ...input, durationMinutes }).success;
  expect([lasts(525_600), lasts(525_601), lasts(null)]).toEqual([true, false, true]);
});

const said = (text: string) => ({
  id: 7,
  date: 1,
  editDate: null,
  text,
  outbound: false,
  media: null,
  buttons: [],
});

test('conversations are forgotten after 30 days, also in the files of the database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tg-test-store-'));
  const file = join(dir, 'state.sqlite');
  let now = 10 * TEXT_KEPT;
  const unlimited = { ...input, durationMinutes: null, maxReads: null, maxWrites: null };
  const files = async () =>
    Buffer.concat(
      await Promise.all(
        (await readdir(dir)).map(async (name) =>
          Buffer.from(await Bun.file(join(dir, name)).bytes()),
        ),
      ),
    ).toString('latin1');
  const s = new TestStore(file, () => now);
  try {
    const works = s.issue(unlimited, '42', 'works', 10).grant.id;
    const ended = s.issue({ ...unlimited, peer: '124' }, '42', 'ended', 10).grant.id;
    for (const id of [works, ended]) {
      s.reserve(id, 'old-read', { operation: 'history' });
      s.finish(id, {
        actionKey: 'old-read',
        outcome: 'succeeded',
        messages: [said('OLD-SECRET')],
      });
      s.reserve(id, 'old-click', { operation: 'click' });
      s.finish(id, {
        actionKey: 'old-click',
        outcome: 'succeeded',
        callbackText: 'OLD-ANSWER',
      });
      s.reserve(id, 'old-unknown', { operation: 'send' });
      s.finish(id, { actionKey: 'old-unknown', outcome: 'unknown' });
      s.reserve(id, 'old-running', { operation: 'send' });
    }
    s.revoke(ended);
    now += TEXT_KEPT;
    s.reserve(works, 'new-click', { operation: 'click' });
    s.finish(works, {
      actionKey: 'new-click',
      outcome: 'succeeded',
      callbackText: 'NEW-ANSWER',
    });
    // The limit itself still belongs to the 30 days.
    s.prune();
    expect(await files()).toContain('OLD-SECRET');

    now += 1;
    s.prune();
    const left = await files();
    expect([left.includes('OLD-SECRET'), left.includes('OLD-ANSWER')]).toEqual([
      false,
      false,
    ]);
    expect(left).toContain('NEW-ANSWER');
    const keys = (id: string) =>
      s
        .audit(id)
        .map(({ actionKey }) => actionKey)
        .filter((key) => /^(old|new)-/.test(key))
        .sort();
    expect(keys(works)).toEqual(['new-click', 'old-click', 'old-running', 'old-unknown']);
    expect(keys(ended)).toEqual(['old-running', 'old-unknown']);
    // The press is not repeated, although its text is gone.
    expect(s.reserve(works, 'old-click', { operation: 'click' }).existing).toEqual({
      actionKey: 'old-click',
      outcome: 'succeeded',
      code: 'PAYLOAD_NOT_RETAINED',
    });
  } finally {
    s.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('only the newest 1000 writes of a grant keep their text', () => {
  const s = new TestStore(':memory:');
  const id = s.issue({ ...input, maxWrites: null }, '42', 'fixture', 10).grant.id;
  try {
    for (let index = 0; index <= 1_000; index += 1) {
      const actionKey = `click-${index}`;
      s.reserve(id, actionKey, { operation: 'click' });
      s.finish(id, { actionKey, outcome: 'succeeded', callbackText: 'answer' });
    }
    s.prune();
    const text = (key: string) => s.receipt(id, key).receipt?.callbackText;
    expect([text('click-0'), text('click-1'), text('click-1000')]).toEqual([
      undefined,
      'answer',
      'answer',
    ]);
  } finally {
    s.close();
  }
});
