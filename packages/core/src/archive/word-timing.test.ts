import { expect, test } from 'bun:test';
import { normalizeWordTiming } from './word-timing';

test('valid intervals are unchanged; reversed intervals retain raw evidence', () => {
  const raw = [
    { word: 'one', start: 1, end: 2 },
    { word: 'two', start: 3, end: 2.8 },
  ];
  const result = normalizeWordTiming(raw);
  expect(result.words[0]).toEqual(raw[0]);
  expect(result.words[1]).toEqual({ word: 'two', start: 3, end: 3 });
  expect(raw[1]?.end).toBe(2.8);
  expect(result.timing.corrections).toEqual([
    { index: 1, start: 3, end: 2.8, correctedEnd: 3 },
  ]);
  expect(result.timing.quality).toBe('approximate');
});

test('negative and nonfinite boundaries fail rather than being fabricated', () => {
  for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => normalizeWordTiming([{ word: 'bad', start: value, end: 2 }])).toThrow();
    expect(() => normalizeWordTiming([{ word: 'bad', start: 1, end: value }])).toThrow();
  }
});
