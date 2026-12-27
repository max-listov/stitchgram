import { expect, test } from 'bun:test';
import { AppError } from 'stitchkit/contract';
import type { Listed } from '../programs/stitchmux';
import { type Settling, settle } from './settle';

const refused = (code: string, message = code) =>
  new AppError(code, { message, status: 409 });

/** A computer whose service and app do what the test says, and the calls that change it. */
function computer(changes: {
  service?: { running?: boolean; unfinished?: boolean } | Error;
  answers?: boolean;
  install?: Error;
  app?: { installed: boolean; running: boolean };
  appInstall?: Error;
  listed?: Listed;
}) {
  const calls: string[] = [];
  const { service, install, app, appInstall } = changes;
  const here: Settling = {
    command: 'stitchgram',
    list: async () => changes.listed ?? { status: 'registered' },
    answers: async () => changes.answers ?? true,
    manager: {
      async status() {
        if (service instanceof Error) throw service;
        return {
          installed: service !== undefined,
          running: service?.running ?? false,
          startsAtBoot: true,
          unfinished: service?.unfinished ?? false,
        };
      },
      async install({ keepStopped } = {}) {
        expect(keepStopped).toBe(true);
        calls.push('service');
        if (install) throw install;
        return { action: 'updated' };
      },
    },
    app: app
      ? {
          status: async () => app,
          async install(open) {
            calls.push(open ? 'app and window' : 'app');
            if (appInstall) throw appInstall;
          },
        }
      : null,
  };
  return { here, calls };
}

test('only what runs here gets the new version', async () => {
  for (const [changes, expected] of [
    [{}, []],
    [{ service: { running: true } }, ['service']],
    // A person has stopped it, and it stays so. The next login starts the new version.
    [{ service: {} }, ['service']],
    // An installation was cut off, so nobody has stopped it.
    [{ service: { unfinished: true } }, ['service']],
    [{ service: refused('FOREIGN_OWNER') }, []],
    [{ app: { installed: false, running: false } }, []],
    [{ app: { installed: true, running: false } }, ['app']],
    [
      { service: { running: true }, app: { installed: true, running: true } },
      ['service', 'app and window'],
    ],
  ] as const) {
    const { here, calls } = computer(changes);
    expect(await settle(here)).toEqual({ ok: true, said: [] });
    expect(calls).toEqual([...expected]);
  }
});

test('a service that worked and does not start brings the previous version back', async () => {
  const install = new Error('The service is not ready:\n  it answers with HTTP 503.');
  for (const [service, answers] of [
    [{ running: true }, true],
    [{ unfinished: true }, false],
  ] as const) {
    const app = { installed: true, running: true };
    const { here, calls } = computer({ service, answers, install, app });
    expect(await settle(here)).toEqual({
      ok: false,
      said: ['The service is not ready: it answers with HTTP 503.'],
    });
    // The previous version has the previous app.
    expect(calls).toEqual(['service']);
  }
});

test('what did not work before does not stop an update', async () => {
  const signedOut = computer({
    service: { running: true },
    answers: false,
    install: new Error('no'),
  });
  expect(await settle(signedOut.here)).toMatchObject({
    ok: true,
    said: [expect.stringContaining('stitchgram setup')],
  });
  const withApp = computer({
    app: { installed: true, running: false },
    appInstall: new Error('It still runs.'),
  });
  expect(await settle(withApp.here)).toMatchObject({
    ok: true,
    said: [expect.stringContaining('It still runs.')],
  });
  const unlisted = computer({
    listed: { status: 'failed', reason: 'the folder is closed' },
  });
  expect(await settle(unlisted.here)).toMatchObject({
    ok: true,
    said: ['StitchMux: the folder is closed'],
  });
});

test('an unknown state of the service is a failure', async () => {
  const { here, calls } = computer({ service: new Error('launchctl is broken') });
  await expect(settle(here)).rejects.toThrow('launchctl is broken');
  expect(calls).toEqual([]);
});
