import { z } from 'zod';

const rawWordSchema = z.object({
  word: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
});
const wordsSchema = z.array(
  rawWordSchema.refine((word) => word.end >= word.start, 'negative word duration'),
);

/** A reversed interval has no duration. Keep raw timing and corrections separately. */
export function normalizeWordTiming(raw: unknown) {
  const source = z.array(rawWordSchema).parse(raw);
  const corrections: {
    index: number;
    start: number;
    end: number;
    correctedEnd: number;
  }[] = [];
  const words = source.map((word, index) => {
    if (word.end >= word.start) return word;
    corrections.push({
      index,
      start: word.start,
      end: word.end,
      correctedEnd: word.start,
    });
    return { ...word, end: word.start };
  });
  return {
    words: wordsSchema.parse(words),
    timing: {
      quality: 'approximate',
      policy: 'reverse-interval-zero-duration',
      corrections,
    },
  };
}
