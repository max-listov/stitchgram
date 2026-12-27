import { expect, test } from 'bun:test';
import { installLatest, latestVersion, update } from './update';

const source = (latest: string, calls: string[] = []) => ({
  version: '0.5.0',
  latest: async () => latest,
  install: async () => {
    calls.push('installed');
    return latest;
  },
});

test('only a newer release is offered and installed', async () => {
  for (const [latest, check, action, installs] of [
    ['0.6.0', false, 'updated', 1],
    ['0.6.0', true, 'available', 0],
    ['0.10.0', true, 'available', 0],
    ['0.5.0', false, 'current', 0],
    ['0.4.9', false, 'current', 0],
  ] as const) {
    const calls: string[] = [];
    expect(await update(source(latest, calls), check)).toMatchObject({ action, latest });
    expect(calls.length).toBe(installs);
  }
});

test('the newest version comes from the manifest, and anything else is no release', async () => {
  const manifest = {
    schema: 'stitch-release/1',
    tool: 'stitchgram',
    version: '1.2.3',
    builtAt: '2026-12-25T00:00:00.000Z',
    requires: [],
    assets: [
      {
        ...{ name: 'stitchgram-linux-x64', platform: 'linux', arch: 'x64' },
        ...{ kind: 'program', sha256: 'a'.repeat(64), bytes: 1 },
      },
      {
        ...{ name: 'install.sh', platform: 'any', arch: 'any' },
        ...{ kind: 'installer', sha256: 'b'.repeat(64), bytes: 1 },
      },
    ],
  };
  let answer = Response.json(manifest);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => answer });
  try {
    expect(await latestVersion(server.url.origin)).toBe('1.2.3');
    for (const wrong of [
      Response.json({ ...manifest, tool: 'another' }),
      Response.json({ ...manifest, version: '1.2.3; rm' }),
      new Response('', { status: 404 }),
      new Response('<html>'),
    ]) {
      answer = wrong;
      await expect(latestVersion(server.url.origin)).rejects.toMatchObject({
        code: 'RELEASE_NOT_AVAILABLE',
      });
    }
  } finally {
    await server.stop(true);
  }
});

test('the installer gets only --json, its last line is the result and its last complaint is the reason', async () => {
  expect(
    await installLatest(
      `[ "$*" = "--json" ] || exit 9\necho working >&2\necho '{"tool":"stitchgram","action":"updated","fromVersion":"0.5.0","toVersion":"0.6.0"}'`,
    ),
  ).toBe('0.6.0');
  await expect(
    installLatest(
      "echo first >&2\nprintf '\\n  The signature does not match.\\n' >&2\nexit 3",
    ),
  ).rejects.toMatchObject({
    code: 'UPDATE_FAILED',
    message: 'The signature does not match.',
  });
});
