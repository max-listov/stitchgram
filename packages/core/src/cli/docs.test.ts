import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instructions } from '../core/instructions';
import { repositoryRoot } from '../core/paths';

interface Example {
  file: string;
  command: string;
  options: string[];
}

/** Every call of the program in the shell examples of the documents. A second word is a subcommand or a value. */
function examples(): Example[] {
  const files = [
    'README.md',
    ...new Bun.Glob('docs/**/*.md').scanSync({ cwd: repositoryRoot }),
  ];
  return files.flatMap((file) => {
    const text = readFileSync(join(repositoryRoot, file), 'utf8');
    return [...text.matchAll(/^```sh\n([\s\S]*?)^```/gm)].flatMap(([, block = '']) =>
      block
        .replaceAll('\\\n', ' ')
        .split('\n')
        .flatMap((line) => {
          const [, command, rest = ''] =
            /^\s*(?:\(umask 077 && )?(?:stitchgram|bun run cli) ((?:app |service )?[A-Za-z]\w*)([^#|]*)/.exec(
              line,
            ) ?? [];
          if (!command) return [];
          return [
            {
              file,
              command,
              options: [...rest.matchAll(/(?<=\s)--([A-Za-z][\w-]*)/g)].flatMap(
                ([, name]) => name ?? [],
              ),
            },
          ];
        }),
    );
  });
}
async function help(command: string) {
  const words = command.startsWith('service ')
    ? ['service']
    : command.split(' ').filter(Boolean);
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'index.ts'), ...words, '--help'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [text, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  return { text, code };
}

test('the help says how to work with StitchGram, as MCP does', async () => {
  expect((await help('')).text).toContain(instructions);
});

test('every command and option in the documents exists', async () => {
  const found = examples();
  expect(found.length).toBeGreaterThan(40);
  const known = new Map<string, Awaited<ReturnType<typeof help>>>();
  const commands = [...new Set(found.map(({ command }) => command))];
  for (let at = 0; at < commands.length; at += 8)
    await Promise.all(
      commands
        .slice(at, at + 8)
        .map(async (command) => known.set(command, await help(command))),
    );
  // The CLI itself adds these to every command.
  const common = new Set(['json', 'table', 'count-by', 'help', 'version']);
  const wrong = found.flatMap(({ file, command, options }) => {
    const { text = '', code = 1 } = known.get(command) ?? {};
    if (code !== 0) return [`${file}: ${command}`];
    return options
      .filter((name) => !common.has(name) && !new RegExp(`--${name}\\b`).test(text))
      .map((name) => `${file}: ${command} --${name}`);
  });
  expect(wrong).toEqual([]);
}, 60_000);
