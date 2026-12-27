import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { macosMarksSource } from 'stitchkit-macos';

/** Marks of the agent runtimes and their drawings. A drawing without its own colours takes the text colour. */
const marks: Readonly<Record<string, string>> = {
  claude: 'claude-color',
  codex: 'codex',
  opencode: 'opencode',
  gemini: 'gemini-color',
  cursor: 'cursor',
  antigravity: 'antigravity-color',
};

/** The marks as Swift source. The build draws them, because AppKit skips SVG filters and misreads compact arcs. */
export function agentMarks(): string {
  const icons = join(
    dirname(Bun.resolveSync('@lobehub/icons-static-svg/package.json', import.meta.dir)),
    'icons',
  );
  return macosMarksSource({
    name: 'agents',
    svgs: Object.fromEntries(
      Object.entries(marks).map(([word, file]) => [
        word,
        readFileSync(join(icons, `${file}.svg`), 'utf8'),
      ]),
    ),
    aliases: { agy: 'antigravity' },
    draw: (svg, width) =>
      new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng(),
  });
}
