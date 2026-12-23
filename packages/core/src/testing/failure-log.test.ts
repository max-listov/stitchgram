import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { environment } from '../env';
import { serviceLogPath } from '../macos/service-log';
import { MARKER, PHONE } from './failure-markers';

/** One process like the service. launchd gives it an open umask and a log that an earlier version wrote. */
const home = mkdtempSync(join(tmpdir(), 'stitchgram-log-'));
const path = serviceLogPath(home);
const modeOf = (...parts: string[]) =>
  (statSync(join(home, ...parts)).mode & 0o777).toString(8);
let log = '';

beforeAll(async () => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `06:00:00 inf peer resolved {"input":"${MARKER}"}\n`);
  chmodSync(path, 0o644);
  const output = openSync(path, 'a');
  const child = Bun.spawn(
    [
      '/bin/sh',
      '-c',
      'umask 022; exec "$0" "$1"',
      process.execPath,
      join(import.meta.dir, 'fixture-failures.ts'),
    ],
    {
      env: { PATH: environment.PATH, HOME: home, LOG_LEVEL: 'debug' },
      stdin: 'ignore',
      stdout: output,
      stderr: output,
      timeout: 30_000,
    },
  );
  const code = await child.exited;
  closeSync(output);
  log = readFileSync(path, 'utf8');
  if (code !== 0) throw new Error(`The fixture ended with ${code}: ${log}`);
}, 40_000);
afterAll(() => rmSync(home, { recursive: true }));

test('a failure shows its operation, account and code in the log, and no private text', () => {
  for (const secret of [
    MARKER,
    PHONE,
    PHONE.slice(1),
    'PrivateMarker',
    '/session.txt',
    home,
  ])
    expect(log).not.toContain(secret);
  const failed = log
    .split('\n')
    .filter((line) => line.includes('operation failed'))
    .map((line) =>
      z
        .object({
          operation: z.string(),
          account: z.string(),
          durationMs: z.number(),
          code: z.string(),
          cause: z.string(),
          waitSeconds: z.number().optional(),
        })
        .parse(JSON.parse(line.slice(line.indexOf('{')))),
    )
    .map(({ operation, account, code, cause, waitSeconds }) => [
      operation,
      account,
      code,
      cause.replace(/ at fixture-failures\.ts:\d+/g, ' at PLACE'),
      waitSeconds,
    ]);
  expect(failed).toEqual([
    [
      'getChat',
      'main',
      'PEER_NOT_FOUND',
      'HttpError 404 PEER_NOT_FOUND < Error at PLACE',
      undefined,
    ],
    [
      'getMessages',
      'main',
      'PEER_NOT_FOUND',
      'HttpError 404 PEER_NOT_FOUND < Error at PLACE',
      undefined,
    ],
    ['sendFile', 'main', 'FILE_NOT_FOUND', 'HttpError 404 FILE_NOT_FOUND', undefined],
    ['sendMessage', 'main', 'TELEGRAM_RETRY_AFTER', 'FloodWaitError 420 FLOOD 12s', 12],
    [
      'sendMessage',
      'main',
      'TELEGRAM_WRITE_REFUSED',
      'RPCError 401 AUTH_KEY_UNREGISTERED',
      undefined,
    ],
    ['sendMessage', 'main', 'TELEGRAM_WRITE_REFUSED', 'RPCError 403', undefined],
    [
      'sendMessage',
      'main',
      'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
      'Error at PLACE < Error ECONNRESET',
      undefined,
    ],
  ]);
  expect(log).toMatch(
    /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} wrn stitchgram:operations operation failed \{/m,
  );
  expect(log).toMatch(
    /ERR stitchgram:operations operation failed: Telegram ended the session/,
  );
  expect(log).toMatch(
    /ERR stitchgram:activity call failed unexpectedly .*"operation":"peers"/,
  );
  expect(log).toMatch(/ERR stitchgram:accounts account did not start .*"account":"work"/);
});

test('the caller learns the reason by its code and gets none of its own text back', () => {
  const answers = z
    .array(z.object({ code: z.string(), text: z.string() }))
    .parse(JSON.parse(readFileSync(join(home, 'answers.json'), 'utf8')));
  expect(answers.map(({ code }) => code)).toEqual([
    'PEER_NOT_FOUND',
    'PEER_NOT_FOUND',
    'FILE_NOT_FOUND',
    'TELEGRAM_RETRY_AFTER',
    'TELEGRAM_WRITE_REFUSED',
    'TELEGRAM_WRITE_REFUSED',
    'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
    'INTERNAL_SERVER_ERROR',
  ]);
  for (const { text } of answers)
    for (const secret of [MARKER, PHONE, home]) expect(text).not.toContain(secret);
});

test('the Telegram library speaks through the service log: waits, an ended session, a lost and restored connection', () => {
  const lines = log
    .split('\n')
    .filter((line) => /stitchgram:(?:teleproto|connection)/.test(line))
    .map((line) =>
      line
        .slice(24)
        .replace(/"durationMs":\d+/, '"durationMs":0')
        .replace(/ at fixture-failures\.ts:\d+/, ' at PLACE'),
    );
  expect(lines).toEqual([
    'wrn stitchgram:teleproto Telegram library report {"account":"main","report":"Connection to dc 2","code":"ECONNREFUSED"}',
    'ERR stitchgram:teleproto Telegram library report {"account":"main","report":"other","cause":"Error at PLACE"}',
    'wrn stitchgram:teleproto Telegram asked to wait {"account":"main","seconds":7,"request":"messages.GetHistory"}',
    'ERR stitchgram:teleproto Telegram ended the session {"account":"main","code":"SESSION_REVOKED"}',
    'inf stitchgram:connection Telegram connected {"account":"main","durationMs":0}',
    'wrn stitchgram:connection Telegram connection lost {"account":"main","durationMs":0}',
    'inf stitchgram:connection Telegram connection restored {"account":"main","durationMs":0}',
  ]);
  // Only the two offline clients of the fixture print this themselves. The real clients have a logger.
  expect(log.match(/Running teleproto version/g)).toHaveLength(2);
});

test('under an open umask the log, new files and new folders belong to the owner only', () => {
  expect([
    modeOf('Library', 'Logs', 'stitchgram-service.log'),
    modeOf('made'),
    modeOf('made', 'file'),
  ]).toEqual(['600', '700', '600']);
  expect(log).toStartWith('# StitchGram service log');
  expect(log).not.toContain('\0');
});
