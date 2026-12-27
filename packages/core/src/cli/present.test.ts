import { expect, test } from 'bun:test';
import { activityEntry } from '@stitchgram/shared';
import { activityLines } from './present';

const entry = activityEntry.parse({
  id: 7,
  at: new Date(2026, 0, 5, 9, 4, 3).getTime(),
  durationMs: 12,
  account: 'main',
  service: 'account',
  operation: 'sendMessage',
  action: null,
  kind: 'effect',
  outcome: 'succeeded',
  code: null,
  caller: 'desk:notes',
  origin: 'Workstation:/work/shop',
  transport: 'http',
  principal: 'operator',
  grant: null,
  key: null,
  target: '512000111',
  targetTitle: 'Nina Example',
  items: null,
  client: null,
  process: null,
  mcpClient: null,
  address: null,
});
const day = new Date(2026, 0, 5, 12);

test('a line says when, who, what, where to, from where and the result', () => {
  expect(activityLines([entry], day).split(/ {2,}/)).toEqual([
    '09:04:03',
    'desk:notes',
    'sendMessage',
    'Nina Example',
    'Workstation shop',
    'ok',
  ]);
  expect(activityLines([entry], new Date(2026, 0, 6))).toStartWith(
    '2026-01-05 09:04:03  ',
  );
  expect(
    activityLines(
      [{ ...entry, outcome: 'refused', code: 'TELEGRAM_WRITE_REFUSED' }],
      day,
    ),
  ).toEndWith('REFUSED TELEGRAM_WRITE_REFUSED');
});

test('a purpose ends the line and cannot control the terminal', () => {
  expect(
    activityLines([{ ...entry, purpose: 'Confirm the\n\u001b[2Jmeeting' }], day),
  ).toEndWith('  ok  — Confirm the  [2Jmeeting');
});

test('a call of another account names it', () => {
  expect(activityLines([{ ...entry, account: 'work' }], day)).toEndWith(
    '  ok  account work',
  );
});

test('a chat title cannot control the terminal or add a line', () => {
  const line = activityLines(
    [{ ...entry, targetTitle: '\u001b[2JFake\nrow\u202e' }],
    day,
  );
  expect(line).not.toContain('\u001b');
  expect(line).not.toContain('\u202e');
  expect(line.split('\n')).toHaveLength(1);
});
