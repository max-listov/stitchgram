import { expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { profileStore } from './profile';

test('named profiles are private and an explicit missing profile never substitutes the only configured profile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'account-profile-'));
  try {
    const store = profileStore(join(dir, 'profiles'));
    const path = store.write('north', {
      url: 'http://localhost:4321',
      token: 'fixture-secret',
      timeoutMs: 1000,
    });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(store.directory)).mode & 0o777).toBe(0o700);
    expect(store.resolve('north').name).toBe('north');
    expect(() => store.resolve('missing')).toThrow('missing');
    expect(() =>
      store.write('../escape', {
        url: 'http://localhost:4321',
        token: 'fixture',
      }),
    ).toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
