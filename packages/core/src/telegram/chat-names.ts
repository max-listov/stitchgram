/** How one name is recognized in another spelling: the other alphabet, or a typing mistake. */

const CYRILLIC: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  ґ: 'g',
  д: 'd',
  е: 'e',
  є: 'ie',
  ж: 'zh',
  з: 'z',
  и: 'i',
  і: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'i',
  ь: '',
  э: 'e',
  ю: 'iu',
  я: 'ia',
};

/** The words of a name as they sound, in Latin letters. Letters of other alphabets stay as they are. */
function spokenWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[а-яєіґ]/g, (letter) => CYRILLIC[letter] ?? letter)
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) =>
      word
        .replaceAll('kh', 'h')
        .replaceAll('ph', 'f')
        .replaceAll('ck', 'k')
        .replaceAll('x', 'ks')
        .replace(/c(?!h)/g, 'k')
        .replaceAll('w', 'v')
        .replace(/[yj]/g, 'i')
        .replace(/(\p{L})\1+/gu, '$1'),
    )
    .filter(Boolean);
}

/** How many letters to change in `typed` to make it the beginning of `word`. Two swapped letters are one change. */
function changes(typed: string, word: string): number {
  let before: number[] = [];
  let last = Array.from({ length: word.length + 1 }, (_, column) => column);
  for (let row = 1; row <= typed.length; row++) {
    const next = [row];
    for (let column = 1; column <= word.length; column++) {
      const same = typed[row - 1] === word[column - 1];
      const swapped =
        row > 1 &&
        column > 1 &&
        typed[row - 1] === word[column - 2] &&
        typed[row - 2] === word[column - 1];
      next.push(
        Math.min(
          (last[column] ?? 0) + 1,
          (next[column - 1] ?? 0) + 1,
          (last[column - 1] ?? 0) + (same ? 0 : 1),
          swapped ? (before[column - 2] ?? 0) + 1 : Number.POSITIVE_INFINITY,
        ),
      );
    }
    before = last;
    last = next;
  }
  return Math.min(...last);
}

/** A short word with one other letter is another word. */
const allowed = (word: string) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

/** The words of all names of a chat, and each name of several words written as one. */
interface Names {
  words: readonly string[];
  joined: readonly string[];
}

function wordDifference(typed: string, { words, joined }: Names): number | null {
  const starts = [...words, ...joined];
  if (starts.some((word) => word.startsWith(typed))) return 0;
  // The middle of a word counts only when enough of it is typed.
  if (typed.length > 2 && words.some((word) => word.includes(typed))) return 0;
  const best = Math.min(...starts.map((word) => changes(typed, word)));
  return best <= allowed(typed) ? best : null;
}

/**
 * How far a chat is from what was typed: 0 when its names have every typed word, more when letters
 * differ, null when it is another chat.
 */
export function nameDifference(
  typed: string,
  names: readonly (string | null)[],
): number | null {
  const wanted = spokenWords(typed);
  if (wanted.length === 0) return null;
  const spoken = names.map((name) => spokenWords(name ?? ''));
  const chat: Names = {
    words: spoken.flat(),
    joined: spoken.filter((words) => words.length > 1).map((words) => words.join('')),
  };
  const each = wanted.map((word) => wordDifference(word, chat));
  const apart = each.reduce<number | null>(
    (sum, difference) => (sum === null || difference === null ? null : sum + difference),
    0,
  );
  const together = wordDifference(wanted.join(''), chat);
  if (apart === null || together === null) return apart ?? together;
  return Math.min(apart, together);
}
