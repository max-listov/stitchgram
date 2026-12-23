import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repositoryRoot } from './paths';

const configModule = join(repositoryRoot, 'packages/core/src/core/config.ts');

async function runIsolated(
  script: string,
  cwd: string,
  env: Record<string, string> = {},
) {
  const child = Bun.spawn(['bun', '--eval', script], {
    cwd,
    env: { PATH: Bun.env.PATH ?? '', HOME: Bun.env.HOME ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

test('root bunfig.toml disables Bun .env autoload', async () => {
  const result = await runIsolated(
    'console.log(JSON.stringify({ id: Bun.env.TG_API_ID ?? null, hash: Bun.env.TG_API_HASH ?? null }))',
    repositoryRoot,
  );
  expect(result.code).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({ id: null, hash: null });
});

test('config loads typed values from env file without mutating Bun.env or leaking secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-config-'));
  const envFile = join(dir, '.env');
  const fileHash = 'fixture-hash-from-file';
  const envToken = 'fixture-token-from-env';
  await writeFile(
    envFile,
    [
      'TG_API_ID=42',
      `TG_API_HASH=${fileHash}`,
      'API_AUTH_TOKEN=',
      'UNDECLARED_KEY=ignored',
      '',
    ].join('\n'),
  );
  try {
    const result = await runIsolated(
      `
        import { EnvError } from 'stitchkit/env';
        import { readEnvFile } from 'stitchkit/env/file';
        import { config, serviceEnv } from ${JSON.stringify(configModule)};

        const loaded = serviceEnv.load({
          environment: {},
          file: readEnvFile(${JSON.stringify(envFile)}),
        });
        const overridden = serviceEnv.load({
          environment: { API_PORT: '4040', API_AUTH_TOKEN: ${JSON.stringify(envToken)} },
          file: readEnvFile(${JSON.stringify(envFile)}),
        });

        let missingCode = null;
        try {
          serviceEnv.load({ environment: {} });
        } catch (error) {
          if (error instanceof EnvError) {
            missingCode = error.issues.map((issue) => issue.name + ':' + issue.reason).sort();
          }
        }

        let invalidSecretMsg = null;
        try {
          serviceEnv.load({ environment: { TG_API_ID: '42', TG_API_HASH: '   ' } });
        } catch (error) {
          if (error instanceof EnvError) invalidSecretMsg = error.message;
        }

        console.log(JSON.stringify({
          configHasTypes: typeof config.apiId === 'number' && typeof config.apiHash === 'string',
          configPort: config.apiPort,
          loaded: {
            id: loaded.TG_API_ID,
            hashMatches: loaded.TG_API_HASH === ${JSON.stringify(fileHash)},
            host: loaded.API_HOST,
            port: loaded.API_PORT,
            token: loaded.API_AUTH_TOKEN,
            redacted: JSON.parse(JSON.stringify(loaded)),
          },
          overriddenPort: overridden.API_PORT,
          overriddenTokenMatches: overridden.API_AUTH_TOKEN === ${JSON.stringify(envToken)},
          secrets: [...serviceEnv.secretNames()].sort(),
          mutatedBunEnv: 'UNDECLARED_KEY' in Bun.env || 'UNDECLARED_KEY' in process.env,
          mutatedUnsetInBunEnv: 'API_HOST' in Bun.env,
          missingCode,
          invalidSecretMsg,
        }));
      `,
      join(repositoryRoot, 'packages/core'),
      { TG_API_ID: '99', TG_API_HASH: 'fixture-startup-hash', API_PORT: '4123' },
    );
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.configHasTypes).toBe(true);
    expect(data.configPort).toBe(4123);
    expect(data.loaded).toEqual({
      id: 42,
      hashMatches: true,
      host: '127.0.0.1',
      port: 3033,
      token: '',
      redacted: {
        TG_API_ID: 42,
        TG_API_HASH: '[redacted]',
        API_HOST: '127.0.0.1',
        API_PORT: 3033,
        API_AUTH_TOKEN: '[redacted]',
      },
    });
    expect(data.overriddenPort).toBe(4040);
    expect(data.overriddenTokenMatches).toBe(true);
    expect(data.secrets).toEqual(['API_AUTH_TOKEN', 'TG_API_HASH']);
    expect(data.mutatedBunEnv).toBe(false);
    expect(data.mutatedUnsetInBunEnv).toBe(false);
    expect(data.missingCode).toEqual(['TG_API_HASH:missing', 'TG_API_ID:missing']);
    expect(data.invalidSecretMsg).toContain('TG_API_HASH: is not valid');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
