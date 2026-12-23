import { expect, test } from 'bun:test';
import { telegramInputs } from '@stitchgram/shared';
import { Api } from 'teleproto';
import { fixture, inGroup, offlineClient, textMessage } from '../testing/fixture-client';
import { readService } from './read';

const page = (...ids: number[]) =>
  new Api.messages.Messages({
    messages: ids.map((id) => textMessage(id, inGroup)),
    topics: [],
    chats: [fixture.group],
    users: [],
  });
const at = (id: number) => new Date((1_700_000_000 + id) * 1000).toISOString();

async function history(input: Record<string, unknown>, ...ids: number[]) {
  await using offline = offlineClient(() => page(...ids));
  const result = await readService(offline.client).iterMessages(
    telegramInputs.iterMessages.parse({ channel: '-100701', ...input }),
  );
  return {
    result,
    ids: result.messages.map((message) => message.id),
    request: offline.requests[0],
  };
}

test('a plain page reads backward, answers oldest first and continues from its oldest message', async () => {
  const { ids, result, request } = await history({ limit: 3 }, 30, 29, 28);
  expect(request).toBeInstanceOf(Api.messages.GetHistory);
  expect(ids).toEqual([28, 29, 30]);
  expect(result.nextOffsetId).toBe(28);
  expect(result.nextAfterId).toBeUndefined();
});

test('each filter reaches Telegram in its own field', async () => {
  const bySender = await history(
    { from: '@nina_example', kind: 'pinned', search: 'harbour', topicId: 5, limit: 1 },
    30,
  );
  expect(bySender.request).toBeInstanceOf(Api.messages.Search);
  expect(bySender.request).toMatchObject({
    q: 'harbour',
    topMsgId: 5,
    filter: { className: 'InputMessagesFilterPinned' },
    fromId: { className: 'InputPeerUser' },
  });
  const comments = await history({ commentsOf: 12, limit: 1 }, 30);
  expect(comments.request).toBeInstanceOf(Api.messages.GetReplies);
  expect(comments.request).toMatchObject({ msgId: 12 });
  expect((await history({ until: at(29), limit: 1 }, 28)).request).toMatchObject({
    originalArgs: { offsetDate: 1_700_000_029 },
  });
});

test('since ends the history without a next page', async () => {
  const { ids, result } = await history({ since: at(29), limit: 10 }, 30, 29, 28, 27);
  expect(ids).toEqual([29, 30]);
  expect(result.nextOffsetId).toBeNull();
});

test('reading forward continues from the newest message, and keeps its place when nothing is new', async () => {
  const { ids, result } = await history({ afterId: 27, limit: 2 }, 29, 28);
  expect(ids).toEqual([28, 29]);
  expect(result).toMatchObject({ nextOffsetId: null, nextAfterId: 29 });
  expect((await history({ afterId: 29, limit: 2 })).result.nextAfterId).toBe(29);
  expect((await history({ afterId: 0, limit: 2 })).result.nextAfterId).toBe(0);
});

test('combinations that Telegram cannot answer are rejected', () => {
  for (const input of [
    { afterId: 1, offsetId: 5 },
    { afterId: 1, since: at(1) },
    { afterId: 1, until: at(1) },
    { commentsOf: 1, search: 'a' },
    { commentsOf: 1, from: 'a' },
    { commentsOf: 1, kind: 'photo' },
    { commentsOf: 1, topicId: 2 },
    { limit: 101 },
    { kind: 'sticker' },
  ])
    expect(
      telegramInputs.iterMessages.safeParse({ channel: 'a', ...input }).success,
    ).toBe(false);
});
