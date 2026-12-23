import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArchiveSource, SourceMessage } from '@stitchgram/shared/archive';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { StringSession } from 'teleproto/sessions';
import { archiveService } from '../service/archive';
import { archiveComments } from './comments';
import { withArchiveLock } from './lock';
import { ExpiredReference, FloodDelay, retryTelegram } from './retry';
import { archiveChannel } from './service';
import { ArchiveStore } from './store';
import { verifyArchive } from './view';

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function directory() {
  const dir = await mkdtemp(join(tmpdir(), 'tg-archive-'));
  directories.push(dir);
  return dir;
}

function message(
  id: number,
  groupedId: string | null = null,
  bytes: number | null = null,
): SourceMessage {
  return {
    id,
    date: 1_700_000_000 + id,
    text: `Words **verbatim** ${id}`,
    groupedId,
    observedAt: '2026-10-04T00:00:00.000Z',
    raw: {
      id,
      message: `Words **verbatim** ${id}`,
      entities: [{ offset: 0, length: 5 }],
      views: 321,
      reactions: { count: 2 },
      futureField: 'retained',
    },
    media:
      bytes === null
        ? null
        : {
            kind: 'video',
            mime: 'video/mp4',
            extension: 'mp4',
            expectedBytes: String(bytes),
            duration: 1,
          },
  };
}

function source(messages: SourceMessage[]) {
  const downloads: number[] = [];
  const cursors: number[] = [];
  let fail = false;
  const adapter: ArchiveSource = {
    channel: '-100123',
    title: 'Example channel',
    async page(offset, limit, head) {
      cursors.push(offset);
      return {
        messages: messages
          .filter((item) => (!offset || item.id < offset) && (!head || item.id <= head))
          .slice(0, limit),
        total: messages.length,
      };
    },
    async download(id, path) {
      downloads.push(id);
      if (fail) throw new Error('NETWORK_FAILURE');
      const item = messages.find((item) => item.id === id);
      await writeFile(path, Buffer.alloc(Number(item?.media?.expectedBytes ?? 1), 7));
    },
  };
  return {
    adapter,
    downloads,
    cursors,
    setFail(value: boolean) {
      fail = value;
    },
  };
}

test('original text, entities and arbitrary Telegram fields survive; videos above 10MB are saved', async () => {
  const dir = await directory();
  const input = message(4, null, 10_000_001);
  const fixture = source([input, message(3)]);
  const result = await archiveChannel(fixture.adapter, {
    channel: '-100123',
    dir,
    pageSize: 1,
  });
  expect(result).toMatchObject({ complete: true, media: 1, downloaded: 1, messages: 2 });
  const stored = await new ArchiveStore(dir).record(4);
  expect(stored?.text).toBe(input.text);
  expect(stored?.raw).toEqual(input.raw);
  expect(stored?.asset?.bytes).toBe(10_000_001);
  const repeat = await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  expect(repeat.complete).toBe(true);
  expect(fixture.downloads).toEqual([4]);
});

test('verification service returns the measured incomplete report and still rejects a missing archive', async () => {
  const dir = await directory();
  const fixture = source([message(4, null, 8)]);
  fixture.setFail(true);
  await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  const client = new TelegramClient(new StringSession(''), 12345, 'fixture', {});
  const service = archiveService(client);
  const report = await service.verifyArchive({ dir });
  expect(report).toMatchObject({
    ok: true,
    complete: false,
    historyExhausted: true,
    messages: 1,
    media: 1,
    downloaded: 0,
  });
  expect(report.errors).toEqual([{ id: 4, error: 'NETWORK_FAILURE' }]);
  await expect(service.verifyArchive({ dir: join(dir, 'missing') })).rejects.toThrow(
    'Archive not found',
  );
});

test('a saved archive names what is missing when its chat is not found, and refuses another chat', async () => {
  const dir = await directory();
  await archiveChannel(source([message(4)]).adapter, { channel: '-100123', dir });
  const chats = new Map<unknown, Entity>([
    ['@other', new Api.User({ id: bigInt(5), self: true })],
  ]);
  class FixtureClient extends TelegramClient {
    override getEntity(input: EntityLike): Promise<Entity>;
    override getEntity(input: EntityLike[]): Promise<Entity[]>;
    override async getEntity(
      input: EntityLike | EntityLike[],
    ): Promise<Entity | Entity[]> {
      const found = Array.isArray(input)
        ? undefined
        : input instanceof Api.InputPeerUser
          ? chats.get('@other')
          : chats.get(input);
      if (!found) throw new Error('Unknown chat');
      return found;
    }
    override async getInputEntity() {
      return new Api.InputPeerUser({ userId: bigInt(5), accessHash: bigInt(1) });
    }
  }
  const client = new FixtureClient(new StringSession(''), 12345, 'fixture', {});
  const invoke = spyOn(client, 'invoke').mockResolvedValue(
    new Api.messages.Dialogs({ dialogs: [], messages: [], chats: [], users: [] }),
  );
  const service = archiveService(client);
  for (const run of [service.refreshArchive, service.archiveComments]) {
    expect(await run({ dir }).catch((error: unknown) => error)).toMatchObject({
      code: 'REQUEST_REFUSED',
      status: 404,
      message: expect.stringContaining('Pass its username as channel'),
    });
    expect(
      await run({ dir, channel: '@other' }).catch((error: unknown) => error),
    ).toMatchObject({ code: 'REQUEST_REFUSED', status: 409 });
  }
  await expect(service.refreshArchive({ dir: join(dir, 'missing') })).rejects.toThrow(
    'Archive not found',
  );
  expect(invoke).toHaveBeenCalled();
});

test('new SDK observation resolves unsupported service media while preserving original raw and leaving paid previews unavailable', async () => {
  const dir = await directory();
  const unsupported = message(4, null, 8);
  unsupported.media = {
    kind: 'unsupported',
    mime: 'application/octet-stream',
    extension: 'bin',
    expectedBytes: null,
    duration: null,
  };
  unsupported.raw.media = { className: 'MessageMediaUnsupported' };
  const paid = {
    ...unsupported,
    id: 3,
    raw: { ...unsupported.raw, media: { className: 'MessageMediaPaidMedia' } },
  };
  const fixture = source([unsupported, paid]);
  expect(
    (await archiveChannel(fixture.adapter, { channel: '-100123', dir })).errors,
  ).toHaveLength(2);
  const refreshed: number[] = [];
  fixture.adapter.read = async (ids) => {
    refreshed.push(...ids);
    return {
      deleted: [],
      messages: ids.map((id) => ({
        ...message(id),
        raw: {
          id,
          className: 'MessageService',
          action: { className: 'MessageActionPaidMessagesPrice' },
        },
      })),
    };
  };
  const report = await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  expect(refreshed).toEqual([4]);
  expect(report).toMatchObject({ messages: 2, media: 1, downloaded: 0, complete: false });
  expect(report.errors).toEqual([{ id: 3, error: 'UNSUPPORTED_MEDIA' }]);
  const stored = await new ArchiveStore(dir).record(4);
  expect(stored?.media).toBeNull();
  expect(stored?.raw.className).toBe('MessageService');
  const observations = join(dir, 'messages/4/observations');
  const [name] = await readdir(observations);
  if (!name) throw new Error('Original observation missing');
  expect(JSON.parse(await readFile(join(observations, name), 'utf8')).raw).toEqual(
    unsupported.raw,
  );
});

test('bounded selection completes an album over page boundaries without claiming full history', async () => {
  const dir = await directory();
  const fixture = source([
    message(5, 'album'),
    message(4, 'album'),
    message(3),
    message(2),
  ]);
  const result = await archiveChannel(fixture.adapter, {
    channel: '-100123',
    dir,
    pageSize: 1,
    limit: 1,
  });
  expect(result).toMatchObject({
    messages: 2,
    posts: 1,
    complete: false,
    historyExhausted: false,
  });
  const full = await archiveChannel(fixture.adapter, {
    channel: '-100123',
    dir,
    pageSize: 1,
  });
  expect(full).toMatchObject({ messages: 4, posts: 3, complete: true });
});

test('interrupted history resumes at its checkpoint without downloading originals again', async () => {
  const dir = await directory();
  const fixture = source([message(5, null, 8), message(4), message(3)]);
  const page = fixture.adapter.page;
  fixture.adapter.page = async (offset, limit, head) => {
    if (offset === 5) throw new Error('INTERRUPTED');
    return page(offset, limit, head);
  };
  await expect(
    archiveChannel(fixture.adapter, { channel: '-100123', dir, pageSize: 1 }),
  ).rejects.toThrow('INTERRUPTED');
  expect((await new ArchiveStore(dir).checkpoint())?.offsetId).toBe(5);
  fixture.adapter.page = page;
  const result = await archiveChannel(fixture.adapter, {
    channel: '-100123',
    dir,
    pageSize: 1,
  });
  expect(result.messages).toBe(3);
  expect(fixture.downloads).toEqual([5]);
});

test('failed download is explicit and repaired on repeat', async () => {
  const dir = await directory();
  const fixture = source([message(5, null, 8)]);
  fixture.setFail(true);
  const failed = await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  expect(failed).toMatchObject({
    complete: false,
    downloaded: 0,
    errors: [{ id: 5, error: 'NETWORK_FAILURE' }],
  });
  fixture.setFail(false);
  expect(
    (await archiveChannel(fixture.adapter, { channel: '-100123', dir })).complete,
  ).toBe(true);
});

test('same-size corruption and missing files fail verification and get repaired', async () => {
  const dir = await directory();
  const fixture = source([message(5, null, 8)]);
  await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  const file = join(dir, 'messages/5/original.mp4');
  await writeFile(file, Buffer.alloc(8, 9));
  expect((await verifyArchive(dir)).errors).toHaveLength(1);
  await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  await rm(file);
  expect((await verifyArchive(dir)).complete).toBe(false);
  await archiveChannel(fixture.adapter, { channel: '-100123', dir });
  expect(fixture.downloads).toEqual([5, 5, 5]);
});

test('empty and truncated downloads are not successful', async () => {
  for (const bytes of [0, 3]) {
    const dir = await directory();
    const fixture = source([message(5, null, 8)]);
    fixture.adapter.download = async (_id, file) => {
      await writeFile(file, Buffer.alloc(bytes));
    };
    const result = await archiveChannel(fixture.adapter, { channel: '-100123', dir });
    expect(result.downloaded).toBe(0);
    expect(result.complete).toBe(false);
    expect(result.errors[0]?.error).toContain(
      bytes === 0 ? 'EMPTY_DOWNLOAD' : 'SIZE_MISMATCH',
    );
  }
});

test('wrong channel, unsafe existing folder and nonadvancing cursor are rejected', async () => {
  const dir = await directory();
  const fixture = source([message(5)]);
  await archiveChannel(fixture.adapter, { channel: '-100123', dir, limit: 1 });
  fixture.adapter.channel = '-100999';
  await expect(
    archiveChannel(fixture.adapter, { channel: '-100999', dir }),
  ).rejects.toThrow('ARCHIVE_CHANNEL_MISMATCH');
  const occupied = await directory();
  await writeFile(join(occupied, 'important.txt'), 'keep');
  await expect(
    archiveChannel(fixture.adapter, { channel: '-100999', dir: occupied }),
  ).rejects.toThrow('ARCHIVE_DIR_NOT_EMPTY');
  expect(await readFile(join(occupied, 'important.txt'), 'utf8')).toBe('keep');
  fixture.adapter.channel = '-100123';
  fixture.adapter.page = async () => ({ messages: [message(5)], total: 2 });
  await expect(
    archiveChannel(fixture.adapter, { channel: '-100123', dir }),
  ).rejects.toThrow('HISTORY_CURSOR_DID_NOT_ADVANCE');
});

test('offset selection never claims entire channel even after reaching the beginning', async () => {
  const dir = await directory();
  const fixture = source([message(5), message(4), message(3)]);
  const result = await archiveChannel(fixture.adapter, {
    channel: '-100123',
    dir,
    offsetId: 4,
  });
  expect(result).toMatchObject({ messages: 1, historyExhausted: true, complete: false });
  expect(
    await archiveChannel(fixture.adapter, { channel: '-100123', dir, offsetId: 4 }),
  ).toEqual(result);
});

test('FloodWait uses its duration; expired reference refreshes; unrelated errors propagate', async () => {
  const waits: number[] = [];
  let attempts = 0;
  let refreshes = 0;
  expect(
    await retryTelegram(
      async () => {
        if (attempts++ === 0) throw new FloodDelay(17);
        if (attempts === 2) throw new ExpiredReference('expired');
        return 'ok';
      },
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
        refresh: async () => {
          refreshes++;
        },
      },
    ),
  ).toBe('ok');
  expect(waits).toEqual([17_000]);
  expect(refreshes).toBe(1);
  await expect(
    retryTelegram(async () => {
      throw new Error('DENIED');
    }),
  ).rejects.toThrow('DENIED');
});

test('parallel mutation is rejected and lock is removed after failure', async () => {
  const dir = await directory();
  await withArchiveLock(dir, async () => {
    await expect(withArchiveLock(dir, async () => 1)).rejects.toThrow('channel archive');
  });
  await expect(
    withArchiveLock(dir, async () => {
      throw new Error('FAILED');
    }),
  ).rejects.toThrow('FAILED');
  expect(await withArchiveLock(dir, async () => 2)).toBe(2);
});

test('discussion threads preserve replies and media; inaccessible discussion is explicit', async () => {
  const dir = await directory();
  const post = message(5);
  post.raw.replies = { replies: 2, comments: true };
  await archiveChannel(source([post]).adapter, { channel: '-100123', dir });
  const replies = source([message(8, null, 8), message(7)]);
  replies.adapter.channel = '-100123#replies:5';
  expect((await archiveComments(dir, async () => replies.adapter)).threads).toEqual([
    { id: 5, status: 'done', messages: 2 },
  ]);
  expect((await verifyArchive(join(dir, 'threads/5'))).complete).toBe(true);
  await archiveComments(dir, async () => replies.adapter);
  expect(replies.downloads).toEqual([8]);
  expect(await readFile(join(dir, 'posts.md'), 'utf8')).toContain(
    '[Comments](threads/5/posts.md)',
  );
  const failed = await archiveComments(dir, async () => {
    throw new Error('DISCUSSION_ACCESS_DENIED');
  });
  expect(failed.threads).toEqual([
    { id: 5, status: 'error', error: 'DISCUSSION_ACCESS_DENIED' },
  ]);
});
