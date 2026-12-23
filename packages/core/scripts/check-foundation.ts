import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import {
  telegramContract,
  telegramOutputs,
  testAdminContract,
  testRunnerContract,
} from '@stitchgram/shared';
import { recordSchema } from '@stitchgram/shared/archive';
import { writeFileAtomic } from 'stitchkit/files';
import { z } from 'zod';
import { profileStore } from '../src/cli/profile';
import { externalPath, runtimePath } from '../src/core/paths';
import { readEventConfig } from '../src/events/config';

const [channel, directory, destination, profile] = process.argv.slice(2);
if (!channel || !directory || !destination || !profile)
  throw new Error(
    'Usage: check:foundation <channel> <absolute archive dir> <absolute evidence file> <CLI profile>',
  );
const dir = externalPath(directory);
const output = externalPath(destination);
const { url, token } = profileStore().resolve(profile).value;
const origin = new URL(url).origin;
if (!token) throw new Error('The foundation probe needs an authenticated profile.');
const checks: { name: string; passed: boolean; detail: unknown }[] = [];
async function originals() {
  const entries = await readdir(join(dir, 'messages'), { recursive: true });
  const hashes: Record<string, { sha256: string; bytes: number }> = {};
  for (const entry of entries.filter((name) => /(^|\/)original\./.test(name)).sort()) {
    const path = join(dir, 'messages', entry);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const measured = {
      sha256: hash.digest('hex'),
      bytes: (await stat(path)).size,
    };
    const record = recordSchema.parse(
      JSON.parse(await readFile(join(dirname(path), 'message.json'), 'utf8')),
    );
    if (
      record.asset?.status !== 'downloaded' ||
      record.asset.path !== relative(dir, path) ||
      record.asset.sha256 !== measured.sha256 ||
      record.asset.bytes !== measured.bytes
    )
      throw new Error(
        `Original fingerprint does not match its metadata: ${relative(dir, path)}`,
      );
    hashes[relative(dir, path)] = measured;
  }
  return hashes;
}
const before = await originals();
async function check(
  name: string,
  path: string,
  body: unknown,
  expected: number,
  authenticated = true,
) {
  const started = performance.now();
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authenticated ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const value: unknown = await response.json();
  const detail = {
    status: response.status,
    expected,
    durationMs: Math.round(performance.now() - started),
    result: value,
  };
  checks.push({ name, passed: response.status === expected, detail });
  return value;
}
const catalog = await check('catalog', '/', undefined, 200);
checks.push({
  name: 'ready-and-coverage',
  passed:
    typeof catalog === 'object' &&
    catalog !== null &&
    'application' in catalog &&
    typeof catalog.application === 'object' &&
    catalog.application !== null &&
    'ready' in catalog.application &&
    catalog.application.ready === true &&
    'endpoints' in catalog &&
    Array.isArray(catalog.endpoints) &&
    catalog.endpoints.length === Object.keys(telegramContract.endpoints).length,
  detail: 'Contract operation catalog; managed application ready',
});
await check('auth-mode', '/', undefined, 401, false);
// Do not retain source text in infrastructure evidence.
const history = await check('history', '/iterMessages', { channel, limit: 2 }, 200);
const historyCheck = checks.find((item) => item.name === 'history');
if (!historyCheck) throw new Error('History probe missing');
historyCheck.detail = {
  readable:
    typeof history === 'object' &&
    history !== null &&
    'messages' in history &&
    Array.isArray(history.messages) &&
    history.messages.length === 2,
};
historyCheck.passed &&=
  typeof history === 'object' &&
  history !== null &&
  'messages' in history &&
  Array.isArray(history.messages) &&
  history.messages.length === 2;
await check('missing-channel', '/archiveChannel', { dir }, 400);
await check('internal-directory', '/verifyArchive', { dir: process.cwd() }, 400);
await check('unknown-operation', '/missing', {}, 404);
const verified = telegramOutputs.verifyArchive.parse(
  await check('verify', '/verifyArchive', { dir }, 200),
);
checks.push({
  name: 'verified-original-count',
  passed: verified.downloaded === Object.keys(before).length,
  detail: {
    originals: Object.keys(before).length,
    downloaded: verified.downloaded,
  },
});
const intake = telegramOutputs.eventsStatus.parse(
  await check('event-status', '/eventsStatus', {}, 200),
);
checks.push({
  name: 'event-config-respected',
  passed: intake.enabled === Boolean(await readEventConfig(runtimePath('events.json'))),
  detail: intake,
});
const binary = Bun.which('stitchgram');
if (!binary) throw new Error('Installed stitchgram binary required');
const cli = Bun.spawn(
  [binary, 'verifyArchive', '--profile', profile, '--dir', dir, '--json'],
  { stdout: 'pipe', stderr: 'pipe' },
);
const cliOutput = await new Response(cli.stdout).text();
const cliError = await new Response(cli.stderr).text();
const cliStatus = await cli.exited;
const cliVerified = telegramOutputs.verifyArchive.safeParse(JSON.parse(cliOutput));
checks.push({
  name: 'installed-cli-verify',
  passed:
    cliStatus === 0 &&
    cliVerified.success &&
    JSON.stringify(cliVerified.data) === JSON.stringify(verified),
  detail: {
    exit: cliStatus,
    media: cliVerified.success ? cliVerified.data.media : null,
    downloaded: cliVerified.success ? cliVerified.data.downloaded : null,
    error: cliError,
  },
});
async function mcp(method: string, params: Record<string, unknown>) {
  const mcpResponse = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json,text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const mcpText = await mcpResponse.text();
  const mcpJson = mcpResponse.headers.get('content-type')?.includes('text/event-stream')
    ? mcpText
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6)
    : mcpText;
  if (!mcpJson) throw new Error('Missing MCP reply');
  const body: unknown = JSON.parse(mcpJson);
  return { status: mcpResponse.status, body };
}
const expectedTools = [
  ...Object.keys(telegramContract.endpoints),
  ...Object.keys(testAdminContract.endpoints).map((name) => `${name}_test_admin`),
  ...Object.keys(testRunnerContract.endpoints).map((name) => `${name}_test`),
].sort();
const listed = await mcp('tools/list', {});
const tools = z
  .object({
    result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
  })
  .parse(listed.body);
checks.push({
  name: 'live-mcp-catalog',
  passed:
    listed.status === 200 &&
    JSON.stringify(tools.result.tools.map((tool) => tool.name).sort()) ===
      JSON.stringify(expectedTools),
  detail: { status: listed.status, count: tools.result.tools.length },
});
const mcpVerified = await mcp('tools/call', {
  name: 'verifyArchive',
  arguments: { dir },
});
const mcpValue = z
  .object({
    result: z.object({ structuredContent: telegramOutputs.verifyArchive }),
  })
  .parse(mcpVerified.body);
checks.push({
  name: 'live-mcp-verify',
  passed:
    mcpVerified.status === 200 &&
    JSON.stringify(mcpValue.result.structuredContent) === JSON.stringify(verified),
  detail: {
    status: mcpVerified.status,
    media: mcpValue.result.structuredContent.media,
    downloaded: mcpValue.result.structuredContent.downloaded,
  },
});
const after = await originals();
checks.push({
  name: 'originals-unchanged',
  passed: JSON.stringify(before) === JSON.stringify(after),
  detail: {
    count: Object.keys(before).length,
    beforeDigest: createHash('sha256').update(JSON.stringify(before)).digest('hex'),
    afterDigest: createHash('sha256').update(JSON.stringify(after)).digest('hex'),
    originals: after,
  },
});
const result = {
  measuredAt: new Date().toISOString(),
  auth: 'bearer',
  passed: checks.every((item) => item.passed),
  checks,
};
await writeFileAtomic(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(
  JSON.stringify(
    {
      passed: result.passed,
      checks: checks.map(({ name, passed }) => ({ name, passed })),
      evidence: output,
    },
    null,
    2,
  ),
);
if (!result.passed) process.exitCode = 1;
