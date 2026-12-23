import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('databases, keys and profiles are private even under an open umask', async () => {
  const home = mkdtempSync(join(tmpdir(), 'stitchgram-private-'));
  const from = (path: string) => JSON.stringify(join(import.meta.dir, '..', path));
  // A process of its own: the umask belongs to the whole process.
  const program = `
		process.umask(0o022);
		const { ActivityStore } = await import(${from('activity/store.ts')});
		const { TestStore } = await import(${from('testing/store.ts')});
		const { ChatKeyStore } = await import(${from('access/key-store.ts')});
		const { managedOperatorKey } = await import(${from('server/operator-key.ts')});
		const home = ${JSON.stringify(home)};
		new ActivityStore(home + "/state/activity.sqlite"); new TestStore(home + "/state/testing.sqlite"); new ChatKeyStore(home + "/state/access.sqlite");
		managedOperatorKey("", 3999, home);
		process.exit(0);`;
  try {
    const child = Bun.spawn([process.execPath, '-e', program], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 20_000,
    });
    expect([await child.exited, await new Response(child.stderr).text()]).toEqual([
      0,
      '',
    ]);
    const found = readdirSync(home, { recursive: true, withFileTypes: true }).map(
      (entry) => {
        const path = join(entry.parentPath, entry.name);
        return {
          path: path.slice(home.length + 1),
          folder: entry.isDirectory(),
          mode: (statSync(path).mode & 0o777).toString(8),
        };
      },
    );
    const files = found.filter(({ folder }) => !folder);
    expect(files.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        'state/activity.sqlite',
        'state/testing.sqlite',
        'state/access.sqlite',
        '.config/stitchgram/operator.key',
        '.config/stitchgram/profiles/local.json',
      ]),
    );
    expect(files.filter(({ mode }) => mode !== '600')).toEqual([]);
    // `.config` belongs to every program of the user.
    expect(
      found.filter(
        ({ path, folder, mode }) => folder && path !== '.config' && mode !== '700',
      ),
    ).toEqual([]);
  } finally {
    rmSync(home, { recursive: true });
  }
}, 30_000);
