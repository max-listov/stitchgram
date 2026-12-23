import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArchiveSource, SourceMessage } from '@stitchgram/shared/archive';
import { refreshArchive } from './refresh';
import { archiveChannel } from './service';
import { ArchiveStore } from './store';
import { verifyArchive } from './view';

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});

interface Post {
  id: number;
  text?: string;
  /** The ID and the content of an attached file. */
  file?: [id: string, content: string];
  views?: number;
  editDate?: number;
  bold?: boolean;
  /** The address of a link and the content of its preview, when Telegram has made one. */
  link?: [url: string, preview?: string];
}
let clock = Date.parse('2026-01-01T00:00:00Z');
function nextTime() {
  clock += 1000;
  return new Date(clock).toISOString();
}
const observe = ({
  id,
  text = `Post ${id}`,
  file,
  link,
  views = 1,
  editDate,
  bold,
}: Post): SourceMessage => ({
  id,
  text,
  date: 1_700_000_000 + id,
  groupedId: null,
  observedAt: nextTime(),
  raw: {
    id,
    message: text,
    views,
    ...(editDate ? { editDate } : {}),
    ...(bold
      ? { entities: [{ className: 'MessageEntityBold', offset: 0, length: 2 }] }
      : {}),
    ...(file
      ? {
          media: {
            className: 'MessageMediaDocument',
            document: { id: file[0], fileReference: { views } },
          },
        }
      : {}),
    ...(link
      ? {
          media: {
            className: 'MessageMediaWebPage',
            webpage: {
              className: 'WebPage',
              url: link[0],
              ...(link[1] ? { photo: { id: link[1] } } : {}),
            },
          },
        }
      : {}),
  },
  media:
    file || link?.[1]
      ? {
          kind: 'document',
          mime: 'text/plain',
          extension: 'txt',
          expectedBytes: String((file?.[1] ?? link?.[1] ?? '').length),
          duration: null,
        }
      : null,
});

/** A channel that the test can change between two passes. */
function channel(posts: Post[]) {
  const downloads: number[] = [];
  const state = {
    posts,
    deleted: new Set<number>(),
    silent: new Set<number>(),
    downloads,
    broken: new Set<number>(),
  };
  const newest = () =>
    state.posts.filter(({ id }) => !state.deleted.has(id)).sort((a, b) => b.id - a.id);
  const source: ArchiveSource = {
    channel: '-1001',
    title: 'Example',
    async page(offset, limit, head) {
      const found = newest()
        .filter(({ id }) => (!offset || id < offset) && (!head || id <= head))
        .slice(0, limit);
      return { messages: found.map(observe), total: found.length };
    },
    async read(ids) {
      const asked = ids.filter((id) => !state.silent.has(id));
      return {
        deleted: asked.filter((id) => state.deleted.has(id)),
        messages: newest()
          .filter(({ id }) => asked.includes(id))
          .map(observe),
      };
    },
    async download(id, path) {
      state.downloads.push(id);
      if (state.broken.has(id)) throw new Error('NETWORK_FAILURE');
      const post = newest().find((item) => item.id === id);
      await writeFile(path, post?.file?.[1] ?? post?.link?.[1] ?? '');
    },
  };
  return {
    state,
    source,
    set: (id: number, change: Partial<Post>) => {
      state.posts = state.posts.map((post) =>
        post.id === id ? { ...post, ...change } : post,
      );
    },
  };
}
async function archived(posts: Post[]) {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(dir);
  const live = channel(posts);
  await archiveChannel(live.source, { channel: '-1001', dir });
  live.state.downloads.length = 0;
  const read = (path: string) => readFile(join(dir, path), 'utf8');
  return {
    dir,
    ...live,
    store: new ArchiveStore(dir),
    read,
    refresh: () => refreshArchive(dir, live.source),
    changes: async () =>
      (await read('changes.jsonl'))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test('an edit keeps the earlier text and its attachment is not loaded again', async () => {
  const { set, refresh, store, state, changes, read } = await archived([
    { id: 1, text: 'Old', file: ['7', 'same'] },
    { id: 2 },
  ]);
  set(1, { text: 'New', editDate: 1_767_225_600 });
  expect(await refresh()).toMatchObject({
    complete: true,
    changes: { checked: 2, edited: 1, deleted: 0, added: 0, unread: 0 },
  });
  expect(await store.record(1)).toMatchObject({
    text: 'New',
    asset: { status: 'downloaded', path: 'messages/1/original.txt' },
  });
  expect((await store.versions(1)).map(({ text }) => text)).toEqual(['Old']);
  expect(state.downloads).toEqual([]);
  expect(await changes()).toMatchObject([
    {
      messageId: 1,
      change: 'edited',
      what: ['text'],
      before: 'Old',
      after: 'New',
      editedAt: '2026-01-01T00:00:00.000Z',
    },
  ]);
  expect(await read('posts.md')).toContain('Earlier text:\n\n> Old');
});

test('growing counters and new file access data make no version', async () => {
  const { set, refresh, store, read } = await archived([
    { id: 1, file: ['7', 'same'], bold: true },
  ]);
  const before = await read('messages/1/message.json');
  set(1, { views: 5000 });
  expect((await refresh()).changes).toMatchObject({ checked: 1, edited: 0 });
  expect(await store.versions(1)).toEqual([]);
  expect(await read('messages/1/message.json')).toBe(before);
  set(1, { bold: false });
  expect((await refresh()).changes.edited).toBe(1);
});

test('a deleted message stays in the archive, and silence about a message is not a deletion', async () => {
  const { state, refresh, store, changes, read } = await archived([
    { id: 1, text: 'Gone' },
    { id: 2 },
    { id: 3 },
  ]);
  state.deleted.add(1);
  state.silent.add(2);
  expect(await refresh()).toMatchObject({
    messages: 3,
    deleted: 1,
    complete: true,
    changes: { checked: 2, deleted: 1, unread: 1 },
  });
  expect(await store.record(1)).toMatchObject({
    text: 'Gone',
    deletedObservedAt: expect.any(String),
  });
  expect((await store.record(2))?.deletedObservedAt).toBeUndefined();
  expect(await changes()).toMatchObject([{ messageId: 1, change: 'deleted' }]);
  expect(await read('posts.md')).toContain('Deleted in Telegram, noticed ');
  expect((await refresh()).changes.deleted).toBe(0);

  state.deleted.clear();
  expect(await refresh()).toMatchObject({ deleted: 0, complete: true });
});

test('a new attachment moves the earlier one aside, and both are verified', async () => {
  const { dir, set, refresh, store, state } = await archived([
    { id: 1, file: ['7', 'first'] },
  ]);
  set(1, { file: ['8', 'second!'] });
  expect(await refresh()).toMatchObject({
    complete: true,
    media: 1,
    downloaded: 1,
    changes: { edited: 1 },
  });
  const [earlier] = await store.versions(1);
  const path = earlier?.asset?.path ?? '';
  expect(path).toMatch(/^messages\/1\/observations\/.+\.txt$/);
  expect([
    await readFile(join(dir, path), 'utf8'),
    await readFile(join(dir, 'messages/1/original.txt'), 'utf8'),
  ]).toEqual(['first', 'second!']);
  expect(state.downloads).toEqual([1]);
  await writeFile(join(dir, path), 'damaged');
  expect((await verifyArchive(dir)).errors).toEqual([
    { id: 1, error: 'EARLIER_MEDIA_MISSING_OR_HASH_MISMATCH' },
  ]);
});

test('a failed download keeps the earlier attachment, and the next pass finishes the work', async () => {
  const { dir, set, refresh, store, state } = await archived([
    { id: 1, file: ['7', 'first'] },
  ]);
  set(1, { file: ['8', 'second!'] });
  state.broken.add(1);
  expect((await refresh()).errors).toEqual([{ id: 1, error: 'NETWORK_FAILURE' }]);
  expect(
    await readFile(join(dir, (await store.versions(1))[0]?.asset?.path ?? ''), 'utf8'),
  ).toBe('first');
  state.broken.clear();
  expect(await refresh()).toMatchObject({
    complete: true,
    errors: [],
    changes: { edited: 0 },
  });
  expect(await store.versions(1)).toHaveLength(1);
});

test('a deleted message without its attachment is lost, and a damaged file of a deleted message is an error', async () => {
  const { dir, state, source, refresh } = await archived([
    { id: 1, file: ['7', 'one'] },
    { id: 2, file: ['8', 'two'] },
  ]);
  const other = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(other);
  state.broken.add(1);
  expect(
    (await archiveChannel(source, { channel: '-1001', dir: other })).errors,
  ).toHaveLength(1);
  state.deleted.add(1);
  expect(await refreshArchive(other, source)).toMatchObject({
    complete: true,
    media: 2,
    downloaded: 1,
    lost: 1,
    deleted: 1,
    errors: [],
  });
  expect(await archiveChannel(source, { channel: '-1001', dir: other })).toMatchObject({
    complete: true,
    lost: 1,
  });

  await refresh();
  await writeFile(join(dir, 'messages/1/original.txt'), 'damaged');
  expect(await verifyArchive(dir)).toMatchObject({
    complete: false,
    lost: 0,
    errors: [{ id: 1 }],
  });
  expect((await archiveChannel(source, { channel: '-1001', dir })).errors).toHaveLength(
    1,
  );
});

test('an interrupted addition of new messages continues, and the older history still ends at the same place', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(dir);
  const { state, source } = channel([1, 2, 3, 4].map((id) => ({ id })));
  await archiveChannel(source, { channel: '-1001', dir, limit: 2, pageSize: 1 });
  const store = new ArchiveStore(dir);
  state.posts.push(...[5, 6, 7].map((id) => ({ id })));
  const { page } = source;
  source.page = async (offset, limit, head) => {
    if (offset === 6) throw new Error('INTERRUPTED');
    return page(offset, Math.min(limit, 1), head);
  };
  await expect(refreshArchive(dir, source)).rejects.toThrow('INTERRUPTED');
  expect(await store.checkpoint()).toMatchObject({
    headId: 4,
    offsetId: 3,
    catchUp: { headId: 7, offsetId: 6 },
  });
  expect((await verifyArchive(dir)).complete).toBe(false);
  source.page = page;
  expect(await refreshArchive(dir, source)).toMatchObject({
    messages: 5,
    changes: { added: 1 },
  });
  const checkpoint = await store.checkpoint();
  expect(checkpoint).toMatchObject({ headId: 7, offsetId: 3 });
  expect(checkpoint).not.toHaveProperty('catchUp');
  expect(checkpoint?.messageIds.at(-1)).toBe(3);
  expect(await archiveChannel(source, { channel: '-1001', dir })).toMatchObject({
    messages: 7,
    complete: true,
  });
});

test('a read that fails halfway keeps what was compared, and the repeat finds only the rest', async () => {
  const { dir, set, refresh, source, store } = await archived(
    Array.from({ length: 101 }, (_, index) => ({ id: index + 1 })),
  );
  set(101, { text: 'First batch' });
  set(1, { text: 'Second batch' });
  const { read } = source;
  source.read = async (ids) => {
    if (ids.includes(1)) throw new Error('INTERRUPTED');
    return (await read?.(ids)) ?? { messages: [], deleted: [] };
  };
  await expect(refresh()).rejects.toThrow('INTERRUPTED');
  expect(await verifyArchive(dir)).toMatchObject({
    complete: true,
    deleted: 0,
    messages: 101,
  });
  expect((await store.record(101))?.text).toBe('First batch');
  source.read = read;
  expect((await refresh()).changes).toMatchObject({ checked: 101, edited: 1 });
  expect(await store.versions(101)).toHaveLength(1);
});

test('a slice of the history gets no newer messages, and another channel is refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(dir);
  const { source } = channel([1, 2, 3].map((id) => ({ id })));
  await archiveChannel(source, { channel: '-1001', dir, offsetId: 3 });
  expect(await refreshArchive(dir, source)).toMatchObject({
    messages: 2,
    changes: { added: 0 },
  });
  await expect(refreshArchive(dir, { ...source, channel: '-1002' })).rejects.toThrow(
    'ARCHIVE_CHANNEL_MISMATCH',
  );
  expect((await readdir(dir)).includes('.archive.lock')).toBe(false);
});

test('an earlier attachment that was never saved is counted as lost, and a damaged one is kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(dir);
  const { state, source, set } = channel([
    { id: 1, file: ['7', 'first'] },
    { id: 2, file: ['8', 'whole'] },
  ]);
  state.broken.add(1);
  await archiveChannel(source, { channel: '-1001', dir });
  state.broken.clear();
  await writeFile(join(dir, 'messages/2/original.txt'), 'damaged');
  set(1, { file: ['9', 'newer'] });
  set(2, { file: ['10', 'newest'] });
  expect(await refreshArchive(dir, source)).toMatchObject({
    complete: true,
    media: 2,
    downloaded: 2,
    lost: 2,
    errors: [],
  });
  const [kept] = await new ArchiveStore(dir).versions(2);
  expect(kept?.asset).toMatchObject({
    status: 'error',
    error: 'MEDIA_MISSING_OR_HASH_MISMATCH',
  });
  expect(await readFile(join(dir, kept?.asset?.path ?? ''), 'utf8')).toBe('damaged');
  set(1, { text: 'Later edit' });
  expect(await refreshArchive(dir, source)).toMatchObject({
    lost: 2,
    changes: { edited: 1 },
  });
});

test('a complete archive with an unfinished addition is not complete', async () => {
  const { dir, state, source, refresh, store } = await archived([{ id: 1 }]);
  state.posts.push({ id: 2 }, { id: 3 });
  const { page } = source;
  source.page = async (offset, limit, head) => {
    if (offset === 3) throw new Error('INTERRUPTED');
    return page(offset, Math.min(limit, 1), head);
  };
  await expect(refresh()).rejects.toThrow('INTERRUPTED');
  expect(await store.checkpoint()).toMatchObject({
    historyExhausted: true,
    catchUp: { headId: 3 },
  });
  expect(await verifyArchive(dir)).toMatchObject({ complete: false, errors: [] });
  source.page = page;
  expect(await refresh()).toMatchObject({ complete: true, messages: 3 });
});

test('a transcript is shown only with the attachment that it was made from', async () => {
  const { dir, set, refresh, store, read } = await archived([
    { id: 1, file: ['7', 'first'] },
  ]);
  const folder = join(dir, 'transcriptions/1');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'transcript.txt'), 'Words');
  await writeFile(
    join(folder, 'receipt.json'),
    JSON.stringify({ sourceSha256: (await store.record(1))?.asset?.sha256 }),
  );
  await refresh();
  expect(await read('posts.md')).toContain('[Transcript]');
  set(1, { file: ['8', 'second!'] });
  await refresh();
  expect(await read('posts.md')).not.toContain('[Transcript]');
});

test('a replaced original with another extension leaves no old file', async () => {
  const { dir, source, set, refresh } = await archived([{ id: 1, file: ['7', 'first'] }]);
  set(1, { file: ['8', 'second!'] });
  const { read } = source;
  source.read = async (ids) => {
    const answer = (await read?.(ids)) ?? { messages: [], deleted: [] };
    return {
      ...answer,
      messages: answer.messages.map((message) => ({
        ...message,
        media: message.media && { ...message.media, extension: 'pdf' },
      })),
    };
  };
  expect(await refresh()).toMatchObject({ complete: true });
  expect((await readdir(join(dir, 'messages/1'))).sort()).toEqual([
    'message.json',
    'observations',
    'original.pdf',
  ]);
});

test('a link preview that Telegram adds, changes or drops is not an edit', async () => {
  const { dir, set, refresh, store, changes } = await archived([
    { id: 1, link: ['https://example.com/a'] },
  ]);
  const original = () => readFile(join(dir, 'messages/1/original.txt'), 'utf8');
  set(1, { link: ['https://example.com/a', 'preview'] });
  expect(await refresh()).toMatchObject({
    complete: true,
    media: 1,
    downloaded: 1,
    changes: { edited: 0 },
  });
  expect(await original()).toBe('preview');
  const links: [string, string?][] = [
    ['https://example.com/a', 'another'],
    ['https://example.com/a'],
  ];
  for (const link of links) {
    set(1, { link });
    expect(await refresh()).toMatchObject({
      complete: true,
      downloaded: 1,
      changes: { edited: 0 },
    });
  }
  expect([await store.versions(1), await changes(), await original()]).toEqual([
    [],
    [],
    'preview',
  ]);
  set(1, { link: ['https://example.com/b', 'new page'], editDate: 1_767_225_600 });
  expect(await refresh()).toMatchObject({ complete: true, changes: { edited: 1 } });
  expect(await changes()).toMatchObject([{ change: 'edited', what: ['attachment'] }]);
  expect([
    await original(),
    await readFile(join(dir, (await store.versions(1))[0]?.asset?.path ?? ''), 'utf8'),
  ]).toEqual(['new page', 'preview']);
});

test('an edit of the text also brings the attachment that an earlier pass could not load', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(dir);
  const { state, source, set } = channel([{ id: 1, file: ['7', 'first'] }]);
  state.broken.add(1);
  await archiveChannel(source, { channel: '-1001', dir });
  state.broken.clear();
  set(1, { text: 'New' });
  expect(await refreshArchive(dir, source)).toMatchObject({
    complete: true,
    downloaded: 1,
    changes: { edited: 1 },
  });
});

test('a finished file of a stopped pass is not lost when its message is deleted', async () => {
  const { dir, state, refresh, store } = await archived([
    { id: 1, file: ['7', 'first'] },
    { id: 2, file: ['8', 'second'] },
  ]);
  for (const id of [1, 2]) {
    const record = await store.record(id);
    if (!record?.asset) throw new Error('record missing');
    await store.saveRecord({
      ...record,
      asset: { ...record.asset, status: 'pending', bytes: null, sha256: null },
    });
    state.deleted.add(id);
  }
  await writeFile(join(dir, 'messages/2/original.txt'), 'half');
  expect(await refresh()).toMatchObject({ media: 2, downloaded: 1, lost: 1, deleted: 2 });
  expect((await store.record(1))?.asset?.status).toBe('downloaded');
});

test('only the account that saved a private chat continues its archive', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-refresh-'));
  directories.push(dir);
  const { source } = channel([{ id: 1 }]);
  const as = (account: string): ArchiveSource => ({
    ...source,
    account: async () => account,
  });
  await archiveChannel(as('42'), { channel: '-1001', dir });
  const store = new ArchiveStore(dir);
  expect(await store.checkpoint()).toMatchObject({ account: '42' });
  const before = await readFile(store.path(1), 'utf8');
  for (const pass of [
    () => refreshArchive(dir, as('43')),
    () => archiveChannel(as('43'), { channel: '-1001', dir }),
  ])
    await expect(pass()).rejects.toThrow('ARCHIVE_ACCOUNT_MISMATCH');
  expect(await readFile(store.path(1), 'utf8')).toBe(before);
  expect(await refreshArchive(dir, as('42'))).toMatchObject({ complete: true });
  const { account, ...older } = (await store.checkpoint()) ?? { account: undefined };
  expect(account).toBe('42');
  await writeFile(join(dir, 'checkpoint.json'), JSON.stringify(older));
  await expect(refreshArchive(dir, as('42'))).rejects.toThrow('ARCHIVE_ACCOUNT_UNKNOWN');
  // A channel numbers its messages itself, so every account can continue.
  expect(await refreshArchive(dir, source)).toMatchObject({ complete: true });
});
