import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync,
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tidyServiceLog } from './service-log';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
/** A log with two append handles, as launchd gives them to the service for its two outputs. */
function opened(content: string) {
  const folder = mkdtempSync(join(tmpdir(), 'stitchgram-service-log-'));
  const path = join(folder, 'service.log');
  writeFileSync(path, content);
  // The umask of the test process does not count.
  chmodSync(path, 0o644);
  const [output, errors] = [openSync(path, 'a'), openSync(path, 'a')];
  cleanups.push(
    () => rmSync(folder, { recursive: true }),
    () => closeSync(output),
    () => closeSync(errors),
  );
  return {
    path,
    output,
    errors,
    read: () => readFileSync(path, 'utf8'),
    mode: () => statSync(path).mode & 0o777,
  };
}
const HEADER = /^# StitchGram service log, format \d+\n/;

test('the content of an earlier version goes once, and later starts keep what the log says', () => {
  const log = opened('06:00:00 inf peer resolved {"input":"private"}\n');
  expect(tidyServiceLog(log)).toBe('tidied');
  expect([log.mode(), log.read().replace(HEADER, '')]).toEqual([0o600, '']);
  writeSync(log.output, 'why the service ended\n');
  expect(tidyServiceLog(log)).toBe('tidied');
  expect(log.read().replace(HEADER, '')).toBe('why the service ended\n');
});

test('a long log keeps its last whole lines, and both outputs go on without a gap', () => {
  const log = opened('');
  tidyServiceLog(log);
  const lines = Array.from({ length: 200 }, (_, index) => `line ${index} ä\n`);
  writeSync(log.output, lines.join(''));
  tidyServiceLog({ ...log, limit: 1024 * 1024 });
  expect(log.read()).toContain('line 0 ä\n');
  tidyServiceLog({ ...log, limit: 1000, kept: 100 });
  writeSync(log.output, 'next\n');
  writeSync(log.errors, 'last\n');
  const kept = log.read();
  expect(kept).toMatch(HEADER);
  expect(kept).not.toContain('\0');
  const rest = kept.replace(HEADER, '').split(/(?<=\n)/);
  expect(rest.slice(0, -2)).toEqual(lines.slice(-(rest.length - 2)));
  expect(rest.length).toBeGreaterThan(5);
  expect(rest.slice(-2)).toEqual(['next\n', 'last\n']);
  expect(kept.length).toBeLessThan(200);
});

test('a file that a person chose for the output stays as it is', () => {
  const own = opened('service log\n');
  const chosen = opened('notes of a person\n'.repeat(100));
  expect(
    tidyServiceLog({ path: own.path, output: chosen.output, limit: 10, kept: 5 }),
  ).toBe('not ours');
  expect(
    tidyServiceLog({
      path: join(own.path, '..', 'missing.log'),
      output: chosen.output,
      limit: 10,
    }),
  ).toBe('not ours');
  expect([chosen.read(), chosen.mode()]).toEqual([
    'notes of a person\n'.repeat(100),
    0o644,
  ]);
  expect([own.read(), own.mode()]).toEqual(['service log\n', 0o644]);
});

test('a process keeps writing to its own shortened log, and leaves a file that a person chose', async () => {
  const own = opened('old format\n');
  const chosen = opened('notes\n');
  const module = JSON.stringify(join(import.meta.dir, 'service-log.ts'));
  const program = `const { tidyServiceLog } = await import(${module});
		const tidy = () => tidyServiceLog({ path: ${JSON.stringify(own.path)}, limit: 2000, kept: 200 });
		tidy();
		for (let index = 0; index < 100; index++) (index % 2 ? console.log : console.error)("row " + index + " " + "x".repeat(40));
		tidy();
		console.log("after"); console.error("end");`;
  for (const log of [own, chosen])
    expect(
      await Bun.spawn([process.execPath, '-e', program], {
        stdin: 'ignore',
        stdout: log.output,
        stderr: log.errors,
        timeout: 20_000,
      }).exited,
    ).toBe(0);
  expect(own.read()).toMatch(HEADER);
  expect(own.read()).toEndWith(`row 99 ${'x'.repeat(40)}\nafter\nend\n`);
  expect(own.read()).not.toMatch(/\0|old format|row 5 /);
  expect(chosen.read()).toStartWith('notes\nrow 0 ');
  expect(chosen.read()).toContain('row 5 ');
  expect(chosen.mode()).toBe(0o644);
}, 30_000);
