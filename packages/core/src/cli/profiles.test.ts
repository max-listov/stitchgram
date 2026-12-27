import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const program = join(import.meta.dir, 'index.ts');
let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stitchgram-profiles-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Starts the sources, and never the program that is installed here. */
async function run(args: string[], input = '') {
  const child = Bun.spawn([process.execPath, program, ...args, '--json'], {
    env: { HOME: home, PATH: `${join(process.execPath, '..')}:/usr/bin:/bin` },
    stdin: new Blob([input]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}
const path = () => join(home, '.config/stitchgram/profiles/server.json');

test('a profile comes through standard input, is private and goes away again', async () => {
  const saved = await run(
    ['configure', '--name', 'server', '--file', '-'],
    JSON.stringify({ url: 'https://example.com', token: 'fixture-key' }),
  );
  expect(saved.code).toBe(0);
  expect(saved.out + saved.err).not.toContain('fixture-key');
  expect(JSON.parse(readFileSync(path(), 'utf8'))).toMatchObject({
    url: 'https://example.com',
    token: 'fixture-key',
  });
  expect(statSync(path()).mode & 0o777).toBe(0o600);
  expect((await run(['remove_profile', '--name', 'server'])).code).not.toBe(0);
  expect(existsSync(path())).toBe(true);
  expect(await run(['remove_profile', '--name', 'server', '--confirm'])).toMatchObject({
    code: 0,
  });
  expect(existsSync(path())).toBe(false);
}, 30_000);

test('a wrong profile is refused by the name of its field and never by its value', async () => {
  for (const [input, code] of [
    ['{"url":"nowhere","token":"fixture-key"}', 'PROFILE_INVALID'],
    ['{"token":"fixture-key"', 'PROFILE_NOT_READABLE'],
  ] as const) {
    const {
      err,
      out,
      code: exit,
    } = await run(['configure', '--name', 'server', '--file', '-'], input);
    expect(exit).toBe(1);
    expect(err).toContain(code);
    expect(out + err).not.toContain('fixture-key');
  }
  expect(existsSync(path())).toBe(false);
  expect((await run(['remove_profile', '--name', '../server', '--confirm'])).code).toBe(
    1,
  );
}, 30_000);

test('a checkout names the reason why it does not update itself', async () => {
  const { err, code } = await run(['update', '--check']);
  expect(code).toBe(1);
  expect(JSON.parse(err)).toMatchObject({
    error: 'CHECKOUT',
    details: { message: expect.stringContaining('Git') },
  });
}, 30_000);
