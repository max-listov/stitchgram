import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { readAccounts } from '../accounts/config';
import { accountSessions } from '../core/session';
import type { ServiceManager } from '../host/managed';
import {
  appConversation,
  type Conversation,
  cancelled,
  type Progress,
} from './conversation';
import { type Installation, login, setup } from './setup';
import type { SignInOptions } from './sign-in';

const keys = { apiId: 12345, apiHash: '0123456789abcdef0123456789abcdef' };
let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stitchgram-setup-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function person(shown: Progress[], refusals: boolean[] = []): Conversation {
  return {
    keys: async (refused) => {
      refusals.push(refused);
      return keys;
    },
    ask: async () => '',
    show: (progress) => {
      shown.push(progress);
    },
  };
}
function manager(state: { running: boolean }, calls: string[]): ServiceManager {
  const note = (name: string, running: boolean) => async () => {
    calls.push(name);
    state.running = running;
    return {};
  };
  return {
    async install() {
      calls.push('install');
      const was = state.running;
      state.running = true;
      return { action: was ? 'unchanged' : 'installed' };
    },
    restart: note('restart', true),
    stop: note('stop', false),
    async uninstall() {
      await note('uninstall', false)();
      return { serviceRemoved: true };
    },
    status: async () => ({
      installed: state.running,
      running: state.running,
      startsAtBoot: true,
      unfinished: false,
    }),
  };
}
function installation(
  over: Partial<Installation> & {
    shown?: Progress[];
    calls?: string[];
    running?: boolean;
  } = {},
): Installation {
  return {
    root,
    sessions: accountSessions(root, 'linux'),
    person: person(over.shown ?? []),
    manager: manager({ running: over.running ?? false }, over.calls ?? []),
    signIn: async ({ onKeysAccepted }) => {
      await onKeysAccepted();
      return { keysRefused: false, name: 'Emma' };
    },
    ready: async () => true,
    users: async () => new Map(),
    signal: new AbortController().signal,
    ...over,
  };
}

test('setup asks once, keeps the keys privately and starts the service', async () => {
  const [shown, calls]: [Progress[], string[]] = [[], []];
  await setup(installation({ shown, calls }));
  const file = join(root, '.env');
  expect(readFileSync(file, 'utf8')).toStartWith(
    `TG_API_ID=12345\nTG_API_HASH=${keys.apiHash}\n`,
  );
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(shown.map(({ show }) => show)).toEqual(['signed-in', 'starting', 'running']);
  expect(calls).toEqual(['install']);
});

test('a keychain that refuses ends the setup before the first question', async () => {
  const asked: boolean[] = [];
  const locked = (account: string) => ({
    ...accountSessions(root, 'linux')(account),
    check: () => Promise.reject(new Error('locked')),
  });
  await expect(
    setup(installation({ person: person([], asked), sessions: locked })),
  ).rejects.toThrow('locked');
  expect(asked).toEqual([]);
  expect(existsSync(join(root, '.env'))).toBe(false);
});

test('a second setup changes nothing and asks nothing', async () => {
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=a\n# mine\n');
  const [shown, calls]: [Progress[], string[]] = [[], []];
  await setup(
    installation({
      shown,
      calls,
      running: true,
      signIn: async () => {
        throw new Error('asked again');
      },
    }),
  );
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe(
    'TG_API_ID=1\nTG_API_HASH=a\n# mine\n',
  );
  expect(calls).toEqual(['install']);
  expect(shown.at(-1)).toMatchObject({ show: 'running', changed: false });
});

test('setup repairs a service that runs without its account', async () => {
  const calls: string[] = [];
  await setup(installation({ calls, running: true, ready: async () => false }));
  expect(calls).toEqual(['stop', 'install']);
});

test('refused keys are asked for again and never saved', async () => {
  const refusals: boolean[] = [];
  let attempts = 0;
  await setup(
    installation({
      person: person([], refusals),
      async signIn({ onKeysAccepted }) {
        if (attempts++ === 0) {
          expect(existsSync(join(root, '.env'))).toBe(false);
          return { keysRefused: true };
        }
        await onKeysAccepted();
        return { keysRefused: false, name: 'Emma' };
      },
    }),
  );
  expect(refusals).toEqual([false, true]);
});

test('a configuration file of the person is never replaced', async () => {
  writeFileSync(join(root, '.env'), 'API_PORT=4000\n');
  await expect(setup(installation())).rejects.toMatchObject({
    code: 'CONFIGURATION_INCOMPLETE',
  });
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe('API_PORT=4000\n');
});

test('another installation is refused before the first question', async () => {
  const calls: string[] = [];
  const other = {
    ...manager({ running: true }, calls),
    status: async () => {
      throw new Error('another installation');
    },
  };
  const asked: boolean[] = [];
  await expect(
    setup(installation({ manager: other, person: person([], asked) })),
  ).rejects.toThrow('another installation');
  expect([calls, asked]).toEqual([[], []]);
});

test('the service starts again when the person leaves the sign-in', async () => {
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=1\n');
  const calls: string[] = [];
  await expect(
    login(
      installation({
        calls,
        running: true,
        signIn: async () => {
          throw cancelled();
        },
      }),
    ),
  ).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(calls).toEqual(['stop', 'install']);
});

const configured = (port = 1) =>
  writeFileSync(join(root, '.env'), `TG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=${port}\n`);
const listed = () => readAccounts(root).map(({ name }) => name);

test('a new account signs in while the service works, and only then the service starts again', async () => {
  configured();
  const calls: string[] = [];
  const seen: SignInOptions[] = [];
  await login(
    installation({
      calls,
      running: true,
      users: async () => new Map([['42', 'main']]),
      signIn: async (options) => {
        calls.push('signed in');
        seen.push(options);
        return { keysRefused: false, name: 'Emma' };
      },
    }),
    'work',
  );
  expect(calls).toEqual(['signed in', 'stop', 'install']);
  expect(seen[0]?.taken).toEqual(new Map([['42', 'main']]));
  expect(listed()).toEqual(['main', 'work']);
});

test('a cancelled sign-in of a new account leaves the service and the list alone', async () => {
  configured();
  const calls: string[] = [];
  await expect(
    login(
      installation({
        calls,
        running: true,
        signIn: async () => {
          throw cancelled();
        },
      }),
      'work',
    ),
  ).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(calls).toEqual([]);
  expect(listed()).toEqual(['main']);
});

test('a listed account signs in only while the service is stopped, and its own user is not a second one', async () => {
  configured();
  writeFileSync(
    join(root, 'accounts.json'),
    JSON.stringify({ accounts: [{ name: 'work' }] }),
  );
  const calls: string[] = [];
  const seen: SignInOptions[] = [];
  await login(
    installation({
      calls,
      running: true,
      users: async () =>
        new Map([
          ['42', 'main'],
          ['43', 'work'],
        ]),
      signIn: async (options) => {
        calls.push('signed in');
        seen.push(options);
        return { keysRefused: false, name: 'Emma' };
      },
    }),
    'work',
  );
  expect(calls).toEqual(['stop', 'signed in', 'install']);
  expect(seen[0]?.taken).toEqual(new Map([['42', 'main']]));
});

test('a service that nobody here can restart is refused before the first question', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  try {
    configured(server.port);
    const asked = () => Promise.reject(new Error('asked'));
    for (const name of ['work', 'main'])
      await expect(login(installation({ signIn: asked }), name)).rejects.toMatchObject({
        code: 'SERVICE_RUNNING',
      });
  } finally {
    await server.stop(true);
  }
});

test('without a service manager the person learns how to start it', async () => {
  const shown: Progress[] = [];
  await setup(installation({ shown, manager: null }));
  expect(shown.at(-1)).toEqual({ show: 'manual' });
});

test('the app gets one line for each question and its closed window ends the sign-in', async () => {
  const input = new PassThrough();
  const lines: string[] = [];
  const ended = new AbortController();
  const app = appConversation(
    input,
    (line) => lines.push(line),
    () => ended.abort(),
  );
  input.write(`${JSON.stringify(keys)}\n"+15550100"\n`);
  expect(await app.keys(false)).toEqual(keys);
  expect(await app.ask({ ask: 'phone' })).toBe('+15550100');
  expect(lines).toEqual(['{"ask":"keys","refused":false}\n', '{"ask":"phone"}\n']);
  const waiting = app.ask({ ask: 'code', inApp: true });
  input.end();
  await expect(waiting).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(ended.signal.aborted).toBe(true);
});

test('the app cannot pass keys of another shape', async () => {
  const input = new PassThrough();
  const app = appConversation(
    input,
    () => {},
    () => {},
  );
  input.write('{"apiId":"12345","apiHash":"x\\nAPI_PORT=1"}\n');
  await expect(app.keys(false)).rejects.toMatchObject({ code: 'INVALID_ANSWER' });
});

test('the options carry the signal of the person', async () => {
  const { signal } = new AbortController();
  const seen: SignInOptions[] = [];
  await setup(
    installation({
      signal,
      signIn: async (options) => {
        seen.push(options);
        return { keysRefused: false, name: 'Emma' };
      },
    }),
  );
  expect(seen[0]?.signal).toBe(signal);
});

test('a sign-in starts an installed service that could not run', async () => {
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=1\n');
  const calls: string[] = [];
  const crashing = {
    ...manager({ running: false }, calls),
    status: async () => ({
      installed: true,
      running: false,
      startsAtBoot: true,
      unfinished: false,
    }),
  };
  await login(installation({ manager: crashing }));
  expect(calls).toEqual(['stop', 'install']);
});

test('a service that cannot start again does not hide why the sign-in ended', async () => {
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=1\n');
  const broken = {
    ...manager({ running: true }, []),
    install: async () => {
      throw new Error('no session');
    },
  };
  await expect(
    login(
      installation({
        manager: broken,
        signIn: async () => {
          throw cancelled();
        },
      }),
    ),
  ).rejects.toMatchObject({
    message: 'Cancelled.',
    hint: 'The service did not start again: no session',
  });
});

test('a person who left does not wait for a service that never becomes ready', async () => {
  writeFileSync(join(root, '.env'), 'TG_API_ID=1\nTG_API_HASH=a\nAPI_PORT=1\n');
  const stuck = {
    ...manager({ running: true }, []),
    install: () => new Promise<never>(() => {}),
  };
  await expect(
    login(
      installation({
        manager: stuck,
        signIn: async () => {
          throw cancelled();
        },
      }),
      'main',
      10,
    ),
  ).rejects.toMatchObject({
    message: 'Cancelled.',
    hint: 'The service did not start again: it is not ready yet.',
  });
});
