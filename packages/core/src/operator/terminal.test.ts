import { expect, test } from 'bun:test';
import { encode } from 'uqr';
import { qrLines } from './terminal';

/** Reads the colors back: the upper half of a character is its text, the lower half its background. */
function modules(lines: string[]): boolean[][] {
  return lines.flatMap((line) => {
    const cells = [...line.matchAll(/38;5;(\d+);48;5;(\d+)m▀/g)];
    return [cells.map((cell) => cell[1] === '16'), cells.map((cell) => cell[2] === '16')];
  });
}

test('the code in the terminal has every module and a light border', () => {
  const url = `tg://login?token=${'Zm9v'.repeat(11)}`;
  const { data, size } = encode(url, { border: 2 });
  const drawn = modules(qrLines(url));
  expect(drawn.slice(0, size)).toEqual(data);
  expect(
    [drawn[0], drawn[1], drawn.at(-1)].every((row) => row?.every((dark) => !dark)),
  ).toBe(true);
});
