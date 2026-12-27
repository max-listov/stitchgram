import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { telegramContract } from '@stitchgram/shared';
import { describeCall } from './classify';
import { journalAction, journalTarget, OTHER } from './names';
import { ActivityStore } from './store';

const ID = '3f0c1f5e-8a44-4b0e-9d3e-5b1c7a2d9e10';
const secrets = [
  'https://t.me/+PrivateMarker12',
  't.me/joinchat/PrivateMarker12',
  'tg://join?invite=PrivateMarker12',
  '+15550199123',
  '+1 555 019 91 23',
  'PrivateMarker text of a message '.repeat(20),
  `tgk_${'PrivateMarker'.repeat(4)}`,
  '123456:PrivateMarker-token',
  'https://example.com/PrivateMarker',
  '@nina_example PrivateMarker',
  'PrivateMarker/7',
  't.me/c/15550199123/7',
];
const LEAK = /PrivateMarker|555/;

test('the journal keeps an ID, a public name and `me`, and replaces everything else', () => {
  for (const kept of ['-100123', '5', 'me', '@nina_example', 'Harbour_News', ID])
    expect(journalTarget(kept)).toBe(kept);
  for (const link of [
    'https://t.me/Harbour_News/7',
    't.me/Harbour_News',
    'http://www.t.me/Harbour_News/',
  ])
    expect(journalTarget(link)).toBe('@Harbour_News');
  for (const secret of secrets)
    expect([secret, journalTarget(secret), journalAction(secret)]).toEqual([
      secret,
      OTHER,
      null,
    ]);
  expect([journalTarget(undefined), journalTarget(null), journalTarget(OTHER)]).toEqual([
    null,
    null,
    OTHER,
  ]);
  for (const action of ['messages.SendVote', 'ban', 'click'])
    expect(journalAction(action)).toBe(action);
});

test('no operation of any service puts a link, a phone number, a text or a token into the subject', () => {
  const operations: [service: string, operation: string][] = [
    ...Object.keys(telegramContract.endpoints).map((operation): [string, string] => [
      '',
      operation,
    ]),
    ['test-admin', 'issue'],
    ['test-admin', 'revoke'],
    ['test', 'run'],
    ['recipients', 'allow'],
    ['recipients', 'remove'],
    ['keys', 'issue'],
    ['keys', 'update'],
    ['keys', 'decide'],
    ['key', 'status'],
  ];
  const seen = new Set<string>();
  for (const [service, operation] of operations)
    for (const secret of secrets) {
      for (const input of [
        ...[
          'channel',
          'to',
          'from',
          'peer',
          'botUsername',
          'id',
          'user',
          'method',
          'action',
          'message',
          'invite',
          'file',
        ].map((field) => ({ [field]: secret })),
        { params: { peer: secret } },
        { params: { channel: secret } },
        { action: { operation: secret, text: secret } },
        { user: secret, action: secret },
      ]) {
        const subject = describeCall(service, operation, input);
        seen.add(subject.service);
        expect([service, operation, input, LEAK.test(JSON.stringify(subject))]).toEqual([
          service,
          operation,
          input,
          false,
        ]);
      }
    }
  expect([...seen].sort()).toEqual([
    'account',
    'key',
    'keys',
    'recipients',
    'test',
    'testAdmin',
  ]);
});

test('the first start after an update cleans the older rows, and the text leaves the file', () => {
  const folder = mkdtempSync(join(tmpdir(), 'stitchgram-names-'));
  const path = join(folder, 'activity.sqlite');
  try {
    const old = new ActivityStore(path);
    const add = (target: string | null, action: string | null) =>
      old.refuse(
        {
          service: 'account',
          operation: 'getChat',
          action,
          kind: 'effect',
          account: 'main',
          target,
          targetTitle: null,
          items: null,
          purpose: null,
          transport: 'http',
          principal: 'operator',
          grant: null,
          key: null,
          client: null,
          process: null,
          mcpClient: null,
          address: null,
        },
        'FIXTURE',
      );
    for (const secret of secrets) add(secret, secret);
    add('https://t.me/Harbour_News/7', 'messages.SendVote');
    add('-100123', 'ban');
    add(null, null);
    old.close();
    // The database as the version before this rule leaves it.
    const before = new Database(path);
    before.exec(
      'DELETE FROM schema_migrations WHERE version=4; PRAGMA wal_checkpoint(TRUNCATE)',
    );
    before.close();
    expect(readFileSync(path, 'latin1')).toMatch(LEAK);

    for (let start = 0; start < 2; start++) {
      const store = new ActivityStore(path);
      const rows = store
        .list({ limit: 100, changesOnly: false, problemsOnly: false })
        .entries.map(({ target, action }) => [target, action]);
      expect(rows).toEqual([
        [null, null],
        ['-100123', 'ban'],
        ['@Harbour_News', 'messages.SendVote'],
        ...secrets.map(() => [OTHER, null]),
      ]);
      for (const file of [path, `${path}-wal`])
        if (existsSync(file)) expect(readFileSync(file, 'latin1')).not.toMatch(LEAK);
      store.close();
    }
  } finally {
    rmSync(folder, { recursive: true });
  }
});
