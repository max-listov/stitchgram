import { expect, test } from 'bun:test';
import { rememberChats } from './own-chats';

const chat = (id: string, title: string) => ({
  id,
  title,
  username: null,
  kind: 'group' as const,
});
const nina = chat('-1', 'Nina Example');
const harbour = chat('-2', 'Harbour Chat');

/** An account whose list changes between two searches. `reads` has the limit of each reading. */
function account(...listed: (typeof nina)[]) {
  const state = { listed, fails: false, time: 0 };
  const reads: number[] = [];
  const chats = rememberChats(
    async (limit) => {
      reads.push(limit);
      if (state.fails) throw new Error('no answer');
      return state.listed.slice(0, limit);
    },
    () => state.time,
  );
  return {
    state,
    reads,
    titles: async () => (await chats()).map(({ title }) => title),
  };
}

test('the whole list is read once, and later searches read only the recent chats', async () => {
  const own = account(nina, harbour);
  const both = ['Nina Example', 'Harbour Chat'];
  expect(await Promise.all([own.titles(), own.titles()])).toEqual([both, both]);
  expect(own.reads).toEqual([Number.POSITIVE_INFINITY, 99]);

  // A new chat and a new name are among the recent ones. A chat further down is still known.
  own.state.listed = [chat('-3', 'Harbour News'), chat('-2', 'Harbour Talk')];
  expect(await own.titles()).toEqual(['Harbour News', 'Harbour Talk', 'Nina Example']);
  expect(own.reads.at(-1)).toBe(99);

  own.state.time += 10 * 60_000;
  expect(await own.titles()).toEqual(['Harbour News', 'Harbour Talk']);
  expect(own.reads.at(-1)).toBe(Number.POSITIVE_INFINITY);
});

test('a list that did not arrive is not remembered', async () => {
  const own = account(nina);
  own.state.fails = true;
  await expect(own.titles()).rejects.toThrow('no answer');
  own.state.fails = false;
  expect(await own.titles()).toEqual(['Nina Example']);
  expect(own.reads).toEqual([Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]);
});
