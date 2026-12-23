import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';

/**
 * Marks of the agent runtimes. The key is the first word of the name that a runtime reports,
 * as in "Claude Code", "claude-ai" or "codex-mcp-client". A mark without its own
 * colours is drawn in the text colour.
 */
const marks: Readonly<Record<string, string>> = {
  claude: 'claude-color',
  codex: 'codex',
  opencode: 'opencode',
  gemini: 'gemini-color',
  cursor: 'cursor',
  antigravity: 'antigravity-color',
};
/** Twice the largest icon on a Retina display. */
const PIXELS = 72;

/**
 * The marks as Swift source, so the app needs no resource files. They are drawn here because
 * AppKit skips SVG filters and misreads compact arcs.
 */
export function agentIcons(): string {
  const folder = join(
    dirname(Bun.resolveSync('@lobehub/icons-static-svg/package.json', import.meta.dir)),
    'icons',
  );
  const rows = Object.entries(marks).map(([name, file]) => {
    const svg = readFileSync(join(folder, `${file}.svg`), 'utf8');
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: PIXELS } })
      .render()
      .asPng();
    return `    "${name}": (template: ${svg.includes('currentColor')}, png: "${Buffer.from(png).toString('base64')}"),`;
  });
  return `/// Generated from @lobehub/icons-static-svg (MIT).\nenum AgentMarks {\n  static let all: [String: (template: Bool, png: String)] = [\n${rows.join('\n')}\n  ]\n}\n`;
}
