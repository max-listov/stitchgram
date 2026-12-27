import { afterAll, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { telegramInputs } from '@stitchgram/shared';
import { Api } from 'teleproto';
import { RPCError } from 'teleproto/errors';
import { stateRoot } from '../core/paths';
import { twoAccounts } from '../testing/fixture-accounts';
import { fixture, inGroup, offlineClient, textMessage } from '../testing/fixture-client';
import { historyService } from './history';

const root = mkdtempSync(join(tmpdir(), 'stitchgram-history-'));
afterAll(() => rmSync(root, { recursive: true }));
const at = (id: number) => new Date((1_700_000_000 + id) * 1000).toISOString();
const live = new AbortController().signal;

/** A group with the messages 1 to `newest`. Like Telegram, it gives at most `size` of them and only older ones. */
function group(newest: number, size = 100, fail?: (page: number) => void) {
  let page = 0;
  return offlineClient((request) => {
    if (request instanceof Api.messages.GetForumTopicsByID)
      return new Api.messages.ForumTopics({
        count: 0,
        topics: [],
        messages: [],
        chats: [],
        users: [],
        pts: 0,
      });
    if (!(request instanceof Api.messages.GetHistory)) return undefined;
    fail?.(++page);
    const below = request.offsetId || Number.POSITIVE_INFINITY;
    const before = request.offsetId ? Number.POSITIVE_INFINITY : request.offsetDate;
    const ids = Array.from({ length: newest }, (_, index) => newest - index)
      .filter((id) => id < below && (!before || 1_700_000_000 + id < before))
      .slice(0, size);
    return new Api.messages.Messages({
      messages: ids.map((id) => textMessage(id, inGroup)),
      topics: [],
      chats: [fixture.group],
      users: [],
    });
  });
}
const input = (name: string, over: object = {}) =>
  telegramInputs.saveHistory.parse({
    channel: '-100701',
    since: at(1),
    file: join(root, name),
    ...over,
  });
const saved = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'));
const idsOf = (name: string) =>
  saved(name).messages.map((message: { id: number }) => message.id);

test('one call saves the whole period, oldest first, and says where it begins and ends', async () => {
  await using offline = group(450);
  const result = await historyService(offline.client).saveHistory(
    input('year/period.json', { since: at(120), until: at(400) }),
    live,
  );
  expect(result).toEqual({
    ok: true,
    file: join(root, 'year/period.json'),
    messages: 280,
    first: { id: 120, date: at(120) },
    last: { id: 399, date: at(399) },
    complete: true,
    nextOffsetId: null,
  });
  expect(idsOf('year/period.json')).toEqual(
    Array.from({ length: 280 }, (_, index) => 120 + index),
  );
  expect(saved('year/period.json')).toMatchObject({
    chat: { id: '-100701', title: 'Harbour Chat' },
    since: at(120),
    until: at(400),
    complete: true,
  });
  const text = readFileSync(result.file, 'utf8');
  expect(text.split('\n').filter((line) => line.startsWith('{"id":'))).toHaveLength(280);
  expect(statSync(result.file).mode & 0o777).toBe(0o600);
});

test('a short page in the middle is not the end of the history', async () => {
  await using offline = group(30, 7);
  const result = await historyService(offline.client).saveHistory(
    input('short.json', { since: at(-1000) }),
    live,
  );
  expect(result).toMatchObject({ messages: 30, complete: true });
  const pages = offline.requests.filter(
    (request) => request instanceof Api.messages.GetHistory,
  );
  expect(pages).toHaveLength(6);
});

test('a period without messages is complete and empty', async () => {
  await using offline = group(30);
  expect(
    await historyService(offline.client).saveHistory(
      input('empty.json', { since: at(1000) }),
      live,
    ),
  ).toMatchObject({ messages: 0, first: null, last: null, complete: true });
  expect(idsOf('empty.json')).toEqual([]);
});

test('a period longer than one call says so and continues in another file', async () => {
  await using offline = group(500);
  const service = historyService(offline.client, {
    messages: 200,
    quickPages: 1,
    pauseMs: 1,
  });
  const newer = await service.saveHistory(input('newer.json', { since: at(150) }), live);
  expect(newer).toMatchObject({ messages: 200, complete: false, nextOffsetId: 301 });
  expect(saved('newer.json')).toMatchObject({ complete: false, nextOffsetId: 301 });
  const older = await service.saveHistory(
    input('older.json', { since: at(150), offsetId: newer.nextOffsetId }),
    live,
  );
  expect(older).toMatchObject({ messages: 151, complete: true, nextOffsetId: null });
  expect([...idsOf('older.json'), ...idsOf('newer.json')]).toEqual(
    Array.from({ length: 351 }, (_, index) => 150 + index),
  );
});

test('a refusal or a stop in the middle leaves no file', async () => {
  await using refused = group(500, 100, (page) => {
    if (page === 3) throw new RPCError('CHANNEL_PRIVATE', new Api.help.GetConfig(), 400);
  });
  await expect(
    historyService(refused.client).saveHistory(input('refused.json'), live),
  ).rejects.toThrow('CHANNEL_PRIVATE');
  const caller = new AbortController();
  await using stopped = group(500, 100, (page) => {
    if (page === 3) caller.abort(new Error('CALLER_LEFT'));
  });
  await expect(
    historyService(stopped.client).saveHistory(input('stopped.json'), caller.signal),
  ).rejects.toThrow('CALLER_LEFT');
  expect(existsSync(join(root, 'refused.json'))).toBe(false);
  expect(existsSync(join(root, 'stopped.json'))).toBe(false);
  expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
});

test('an existing file, a closed folder and the chat with sign-in codes are refused before any reading', async () => {
  await using offline = group(5);
  const service = historyService(offline.client);
  writeFileSync(join(root, 'mine.json'), 'mine');
  symlinkSync(join(root, 'nowhere'), join(root, 'link.json'));
  for (const [over, code] of [
    [{ file: join(root, 'mine.json') }, 'FILE_EXISTS'],
    [{ file: join(root, 'link.json') }, 'FILE_EXISTS'],
    [{ file: 'relative.json' }, 'PATH_NOT_ABSOLUTE'],
    [{ file: join(stateRoot, 'history.json') }, 'PATH_NOT_ALLOWED'],
    [{ channel: '777000' }, 'SERVICE_CHAT_CLOSED'],
  ] as const)
    await expect(
      service.saveHistory(input('new.json', over), live),
    ).rejects.toMatchObject({ code });
  expect(offline.requests).toEqual([]);
  expect(readFileSync(join(root, 'mine.json'), 'utf8')).toBe('mine');
  expect(existsSync(join(root, 'new.json'))).toBe(false);
});

test('the call is one line of the journal, without the path', async () => {
  await using offline = group(150);
  await using accounts = await twoAccounts({
    answer: (request) =>
      request instanceof Api.messages.GetHistory
        ? offline.client.invoke(request)
        : undefined,
  });
  const file = join(root, 'journal.json');
  const { status, text } = await accounts.send('/saveHistory', {
    channel: '-100701',
    since: at(1),
    file,
  });
  expect([status, JSON.parse(text).messages]).toEqual([200, 150]);
  const { entries } = accounts.store.list({
    limit: 10,
    changesOnly: false,
    problemsOnly: false,
  });
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ operation: 'saveHistory', outcome: 'succeeded' });
  expect(JSON.stringify(entries)).not.toContain('journal.json');
});

test('a period that ends before it begins is rejected', () => {
  const period = { channel: 'a', file: '/data/history.json', since: at(5) };
  const accepts = (value: object) => telegramInputs.saveHistory.safeParse(value).success;
  expect(accepts(period)).toBe(true);
  expect(accepts({ ...period, until: at(6) })).toBe(true);
  expect(accepts({ ...period, until: at(5) })).toBe(false);
  expect(accepts({ channel: 'a', file: '/data/history.json' })).toBe(false);
});
