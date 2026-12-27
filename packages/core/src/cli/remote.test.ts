import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accountHeader,
  activityContract,
  keyContract,
  keysContract,
  telegramContract,
  testAdminContract,
  testRunnerContract,
  windowContract,
} from '@stitchgram/shared';
import { z } from 'zod';
import { agentOf } from './origin';
import { cliGlobals, profileStore } from './profile';
import { remoteSurface } from './remote';

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

test('no operation has a field with the name of a common option', () => {
  const options = Object.keys(cliGlobals.shape);
  const taken = [
    telegramContract,
    testAdminContract,
    testRunnerContract,
    activityContract,
    keysContract,
    keyContract,
    windowContract,
  ].flatMap(({ endpoints }) =>
    Object.entries(endpoints).flatMap(([name, endpoint]) => {
      const input = 'input' in endpoint ? endpoint.input : undefined;
      return input instanceof z.ZodObject
        ? options
            .filter((option) => option in input.shape)
            .map((option) => `${name}.${option}`)
        : [];
    }),
  );
  expect(options).toContain('account');
  expect(taken).toEqual([]);
});

test('the account comes from the option, then from the profile, and is absent without both', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'stitchgram-remote-'));
  cleanups.push(() => rmSync(directory, { recursive: true }));
  const seen: (string | null)[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      seen.push(request.headers.get(accountHeader));
      return Response.json({
        ok: true,
        enabled: false,
        windowOpen: false,
        acceptFailures: 0,
      });
    },
  });
  cleanups.push(() => server.stop(true));
  const store = profileStore(join(directory, 'profiles'));
  const profile = { url: server.url.origin, token: 'fixture', timeoutMs: 1000 };
  store.write('plain', profile);
  store.write('work', { ...profile, account: 'work' });
  for (const globals of [
    { profile: 'plain' },
    { profile: 'work' },
    { profile: 'work', account: 'home' },
  ]) {
    const surface = remoteSurface(store, 'Claude Code');
    surface.resolveAuth(cliGlobals.parse(globals));
    await surface.services[0]?.methods.eventsStatus?.handler({
      input: {},
      params: {},
      source: 'cli',
    });
  }
  expect(seen).toEqual([null, 'work', 'home']);
  expect(cliGlobals.safeParse({ account: '../home' }).success).toBe(false);
});

test('an agent takes the operator key only by name, and a narrow key or a person needs no name', () => {
  const directory = mkdtempSync(join(tmpdir(), 'stitchgram-agent-'));
  cleanups.push(() => rmSync(directory, { recursive: true }));
  const using = (token: string, agent: string | null, profile?: string) => {
    const store = profileStore(join(directory, token));
    store.write('local', { url: 'http://127.0.0.1:1', token, timeoutMs: 1000 });
    return () => remoteSurface(store, agent).resolveAuth(cliGlobals.parse({ profile }));
  };
  expect(using('operator', 'Claude Code')).toThrow('Claude Code has no key of its own');
  expect(using('operator', 'Claude Code', 'local')()).toEqual({ profile: 'local' });
  expect(using('operator', null)()).toEqual({ profile: 'local' });
  for (const token of ['tgk_narrow', 'tgt_narrow'])
    expect(using(token, 'Codex')()).toEqual({ profile: 'local' });
  const several = profileStore(join(directory, 'operator'));
  several.write('elsewhere', { url: 'http://127.0.0.1:2', token: 'x', timeoutMs: 1000 });
  expect(using('operator', null)()).toEqual({ profile: 'local' });
  expect(using('operator', 'Codex')).toThrow('"local" opens the whole Telegram account');
  several.setDefault('elsewhere');
  expect(using('operator', null)()).toEqual({ profile: 'elsewhere' });
  expect([
    agentOf({ CLAUDECODE: '1' }),
    agentOf({ ANTIGRAVITY_AGENT: '1' }),
    agentOf({ AI_AGENT: 'robot' }),
    agentOf({ AI_AGENT: '' }),
    agentOf({}),
  ]).toEqual(['Claude Code', 'Antigravity', 'robot', null, null]);
});
