import { expect, test } from 'bun:test';
import { layer } from 'teleproto/tl/generated/schema';
import { apiDefinitions, closedFields } from './api-call';
import { readMethods, writeMethods } from './api-methods';

const METHODS = 923;
const allowed = [...readMethods, ...writeMethods.keys()];

test('a new Telegram layer needs a review of the method lists', () => {
  // Before you change this number, compare the fields of every method in api-methods.ts.
  expect(layer).toBe(237);
  // The library can add a method without a new layer.
  expect([...apiDefinitions().values()].filter((item) => item.isFunction)).toHaveLength(
    METHODS,
  );
});

test('every listed method exists, once, and reads and writes do not overlap', () => {
  const known = apiDefinitions();
  expect(allowed.filter((name) => !known.get(name)?.isFunction)).toEqual([]);
  expect(new Set(allowed).size).toBe(allowed.length);
});

test('account security, money, calls and client internals stay closed', () => {
  const closed =
    /^(auth|payments|wallet|phone|smsjobs|toncenter|fragment|upload|updates|langpack)\./;
  expect(allowed.filter((name) => closed.test(name))).toEqual([]);
  for (const name of [
    'account.GetPassword',
    'account.GetAuthorizations',
    'account.ResetAuthorization',
    'account.DeleteAccount',
    'account.InitTakeoutSession',
    'account.GetTmpPassword',
    'bots.ExportBotToken',
    'contacts.ExportContactToken',
    'contacts.ResolvePhone',
    'contacts.ImportContacts',
    'messages.GetBotCallbackAnswer',
    'messages.GetInlineBotResults',
    'messages.GetMessagesViews',
    'messages.ExportChatInvite',
    'messages.GetExportedChatInvites',
    'messages.AcceptUrlAuth',
    'messages.RequestWebView',
    'messages.SendPaidReaction',
    'messages.SendMedia',
    'messages.DeleteMessages',
    'messages.DeleteHistory',
    'messages.ForwardMessages',
    'channels.DeleteChannel',
    'channels.EditCreator',
    'invokeWithLayer',
  ]) {
    expect(allowed).not.toContain(name);
  }
});

test('a method that changes something is not a read, and one that reaches a person checks the recipient list', () => {
  expect(
    [...readMethods].filter((name) =>
      /^\w+\.(Edit|Save|Send|Set|Delete|Update|Toggle|Create|Add|Install|Read[A-Z])/.test(
        name,
      ),
    ),
  ).toEqual([]);
  for (const name of [
    'messages.SendMessage',
    'messages.SetTyping',
    'messages.StartBot',
    'messages.SendVote',
    'contacts.AddContact',
  ])
    expect([name, writeMethods.get(name)]).toEqual([name, { addressed: true }]);
});

test('a field about money or sign-in, at any depth, is closed', () => {
  const known = apiDefinitions();
  const byType = Map.groupBy(
    [...known.values()].filter((item) => !item.isFunction),
    (item) => item.result,
  );
  const seen = new Set<string>();
  const risky = new Set<string>();
  const visit = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const field of known.get(name)?.fields ?? []) {
      if (closedFields.has(field.name)) continue;
      if (/stars|paid|price|phone|password|token|invoice/i.test(field.name))
        risky.add(`${name}.${field.name}`);
      // Peers are resolved by name and never read from an object.
      if (field.type && !/^Input(Peer|User|Channel)$/.test(field.type))
        for (const item of byType.get(field.type) ?? []) visit(item.fullName);
    }
  };
  allowed.forEach(visit);
  // Two filters of reads. Neither pays nor shows a number.
  expect([...risky].sort()).toEqual([
    'channels.GetSendAs.forPaidReactions',
    'contacts.GetTopPeers.phoneCalls',
  ]);
});
