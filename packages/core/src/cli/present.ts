import { basename } from 'node:path';
import { type ActivityEntry, activityPage, MAIN_ACCOUNT } from '@stitchgram/shared';
import { type CliCommandSettings, defineCliResult } from 'stitchkit/cli';

const results: Record<ActivityEntry['outcome'], string> = {
  running: 'running',
  succeeded: 'ok',
  refused: 'REFUSED',
  failed: 'FAILED',
  unknown: 'UNCONFIRMED',
};
/** Titles come from Telegram and callers. They must not move the terminal cursor. */
const plain = (text: string) => text.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ');
const clip = (text: string, width: number) => {
  const letters = [...plain(text)];
  return letters.length > width
    ? `${letters.slice(0, width - 1).join('')}…`
    : letters.join('').padEnd(width);
};

/** One line per call: when, who, what, where to, from where and the result. */
export function activityLines(
  entries: readonly ActivityEntry[],
  now = new Date(),
): string {
  const today = now.toDateString();
  const lines = entries.map((entry) => {
    const at = new Date(entry.at);
    const two = (value: number) => String(value).padStart(2, '0');
    const time = `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
    const day =
      at.toDateString() === today
        ? ''
        : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} `;
    const slash = entry.origin?.indexOf('/') ?? -1;
    const origin =
      entry.origin && slash >= 0
        ? `${entry.origin.slice(0, slash).replace(/:$/, '')} ${basename(entry.origin.slice(slash)) || '/'}`.trimStart()
        : (entry.origin ?? entry.mcpClient ?? entry.address ?? '-');
    return [
      `${day}${time}`.padEnd(19),
      clip(entry.caller, 26),
      clip(entry.action ? `${entry.operation} ${entry.action}` : entry.operation, 20),
      clip(entry.targetTitle ?? entry.target ?? '-', 24),
      clip(origin, 28),
      `${results[entry.outcome]}${entry.outcome !== 'succeeded' && entry.code ? ` ${plain(entry.code)}` : ''}`,
      ...(entry.account && entry.account !== MAIN_ACCOUNT
        ? [`account ${entry.account}`]
        : []),
      ...(entry.purpose ? [`— ${plain(entry.purpose)}`] : []),
    ]
      .join('  ')
      .trimEnd();
  });
  return lines.join('\n');
}

/** A person at a terminal gets lines. Pipes, agents and `--json` get the complete records. */
export const commandSettings: Record<string, CliCommandSettings> = {
  list_activity: {
    result: defineCliResult(activityPage, {
      present({ result, options }) {
        if (options.json) return `${JSON.stringify(result)}\n`;
        if (!process.stdout.isTTY) return `${JSON.stringify(result, null, 2)}\n`;
        if (result.entries.length === 0) return 'No records.\n';
        const shown =
          result.entries.length < result.total
            ? `\n${result.entries.length} of ${result.total}. Older: --before ${result.nextBefore}`
            : '';
        return `${activityLines(result.entries)}${shown}\n`;
      },
    }),
  },
};
