import { expect, test } from 'bun:test';
import { KnownPeers } from './peers';
import { peerPhotos } from './photos';

const jpeg = new Uint8Array([0xff, 0xd8, 1]);

test('photos are read a few at a time, once per peer, and again after a day', async () => {
  let now = 0;
  let active = 0;
  let most = 0;
  const reads: string[] = [];
  const photo = peerPhotos(
    async (id) => {
      reads.push(id);
      most = Math.max(most, ++active);
      await Bun.sleep(1);
      active--;
      return id === '2' ? null : jpeg;
    },
    () => now,
  );
  expect(await Promise.all([photo('1'), photo('2'), photo('1')])).toEqual([
    '/9gB',
    null,
    '/9gB',
  ]);
  expect(await photo('2')).toBeNull();
  expect(reads).toEqual(['1', '2']);
  await Promise.all(Array.from({ length: 12 }, (_, index) => photo(String(index + 10))));
  expect(most).toBe(4);
  expect(reads).toHaveLength(14);
  now = 25 * 3_600_000;
  await photo('1');
  expect(reads).toHaveLength(15);
});

test('a failure keeps the last photo, is not repeated at once and does not block the next peer', async () => {
  let now = 0;
  let fail = false;
  let reads = 0;
  const photo = peerPhotos(
    async () => {
      reads++;
      if (fail) throw new Error('fixture');
      return jpeg;
    },
    () => now,
  );
  await photo('1');
  now = 25 * 3_600_000;
  fail = true;
  expect(await photo('1')).toBe('/9gB');
  expect(await photo('1')).toBe('/9gB');
  expect(reads).toBe(2);
  expect(await photo('2')).toBeNull();
  fail = false;
  now += 11 * 60_000;
  expect(await photo('2')).toBe('/9gB');
});

test('only IDs and usernames from known dialogs lead to a photo', () => {
  const peers = new KnownPeers();
  peers.add({
    id: '-100123',
    username: 'Fixture_News',
    title: 'Fixture news',
    kind: 'channel',
  });
  expect(peers.id('https://t.me/fixture_news/5')).toBe('-100123');
  expect(peers.id('@Fixture_News')).toBe('-100123');
  expect(peers.id('512')).toBe('512');
  expect(peers.id('me')).toBe('me');
  expect(peers.id('@somebody_else')).toBeNull();
});

test('the chat with oneself is named as in Telegram', () => {
  const peers = new KnownPeers();
  peers.self = '42';
  peers.add({ id: '42', title: 'Owner', username: 'owner', kind: 'person' });
  peers.add({ id: '5', title: 'Nina', username: null, kind: 'person' });
  expect([peers.title('@owner'), peers.title('me'), peers.title('5')]).toEqual([
    'Saved Messages',
    'Saved Messages',
    'Nina',
  ]);
  expect(peers.get('42')?.title).toBe('Saved Messages');
});
