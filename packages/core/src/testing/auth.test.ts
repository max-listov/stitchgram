import { expect, test } from 'bun:test';
import { testAdminContract, testRunnerContract } from '@stitchgram/shared';
import { createHandler, implement } from 'stitchkit/server';
import { principalPolicy } from '../server/principal';
import { TestStore } from './store';

test('scoped principal cannot become account owner, also with an invalid scoped key', async () => {
  const policy = principalPolicy('fixture-owner', {
    bot: (t) => (t === 'tgt_fixture' ? 'grant' : null),
  });
  const store = new TestStore(':memory:');
  const grant = store.issue(
    {
      peer: '123',
      subject: 'fixture',
      project: 'acme/shop',
      task: 'test',
      durationMinutes: 1,
      maxReads: 1,
      maxWrites: 1,
      allowWrites: false,
      allowMedia: false,
      effectsAcknowledged: true,
    },
    '42',
    'fixture',
    1,
  ).grant;
  const services = [
    implement(testRunnerContract, {
      status: () => ({
        ...grant,
        connection: {
          state: 'disconnected',
          connected: false,
          observedAt: new Date().toISOString(),
        },
      }),
      receipt: () => ({ receipt: null }),
      run: () => {
        throw new Error('allowed-test');
      },
    }),
    implement(testAdminContract, {
      grants: () => [],
      update: () => {
        throw new Error('must not run');
      },
      issue: () => {
        throw new Error('owner');
      },
      revoke: () => ({ ok: true }),
      audit: () => [],
    }),
  ];
  const h = createHandler({ services, hooks: { authorize: policy.authorize } });
  async function call(path: string, token: string) {
    return h(
      new Request(`http://localhost/${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: '{}',
      }),
    );
  }
  expect((await call('test-admin/grants', 'tgt_fixture')).status).toBe(403);
  expect((await call('test-admin/grants', 'tgt_bad')).status).toBe(401);
  expect((await call('test/status', 'tgt_bad')).status).toBe(401);
  expect((await call('test/status', 'tgt_fixture')).status).toBe(200);
  store.close();
  expect((await call('test-admin/grants', 'fixture-owner')).status).toBe(200);
});
