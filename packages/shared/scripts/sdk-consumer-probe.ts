// StitchKit copies just this file into an isolated consumer of the packed SDK.
import {
  createStitchGramClient,
  createStitchGramKeyClient,
  createStitchGramTestClient,
  type StitchGramClient,
  StitchGramError,
  type StitchGramKeyClient,
  type StitchGramTestClient,
  telegramContract,
} from '@stitchgram/sdk';
import { product } from '@stitchgram/sdk/product';
import { telegramInputs, telegramOutputs } from '@stitchgram/sdk/telegram';
import {
  type TestGrantDraft,
  type TestPublicAction,
  type TestReceipt,
  type TestResult,
  type TestStatus,
  testGrantInput,
  testReceipt,
  testResult,
  testStatus,
} from '@stitchgram/sdk/testing';
import type { ProductDescription } from 'stitchkit/products';

async function consumer(baseUrl: string, token: string, signal: AbortSignal) {
  void (product satisfies ProductDescription);
  // @ts-expect-error The description has no private half of a key.
  void product.privateKeys;
  const owner: StitchGramClient = createStitchGramClient({
    baseUrl,
    token,
    timeoutMs: 1_000,
    account: 'work',
    fetch,
    client: { app: 'sample', version: '1.0.0' },
  });
  const page = await owner.account.iterMessages({ channel: 'sample' });
  const cursor: number | null = page.nextOffsetId;
  const messages: string[] = page.messages.map((message) => message.text);
  const [first] = page.messages;
  const writer: string | null | undefined = first?.author.name;
  const topicId: number | undefined = first?.topic?.id;
  const answersTo: number | undefined = first?.replyTo?.messageId;
  // @ts-expect-error Telegram does not always send the name of an author.
  void (first?.author.name satisfies string | undefined);
  // @ts-expect-error Telegram's own object is there only when the call asked for it.
  void first?.raw.className;
  void owner.account.iterMessages({
    channel: 'sample',
    raw: true,
    purpose: 'Check a post',
  });
  // @ts-expect-error A purpose is text.
  void owner.account.getMe({ purpose: 1 });
  const downloaded = await owner.account.downloadMedia({
    channel: 'sample',
    messageIds: [1],
    dir: '/fixture/media',
  });
  const downloadedFiles: string[] = downloaded.files;
  // @ts-expect-error Downloaded file names are strings, not counts.
  void (downloaded.files satisfies number[]);
  const chats = await owner.account.findChats({ query: 'sample' });
  const sure: boolean | undefined = chats.chats[0]?.exact;
  const period = await owner.account.saveHistory({
    channel: 'sample',
    since: '2030-01-01T00:00:00Z',
    file: '/fixture/history.json',
  });
  const wholePeriod: boolean = period.complete;
  const firstSaved: string | undefined = period.first?.date;
  // @ts-expect-error A period can be empty.
  void period.first.date;
  // @ts-expect-error A period needs its first moment.
  void owner.account.saveHistory({ channel: 'sample', file: '/fixture/history.json' });
  const spoken = await owner.account.transcribeMessages({
    channel: 'sample',
    messageIds: [1],
  });
  const texts: string[] = spoken.results.map((result) =>
    result.status === 'done' ? result.text : result.error,
  );
  // @ts-expect-error A message that failed has no text.
  void spoken.results[0]?.text;
  // @ts-expect-error A page can have no continuation.
  void (page.nextOffsetId satisfies number);
  // @ts-expect-error Destructive operations require explicit confirmation.
  void owner.account.deleteMessages({ channel: 'sample', messageIds: [1] });
  // @ts-expect-error Account operations require a target channel.
  void owner.account.getMessages({ messageIds: [1] });
  const sent = await owner.account.sendMessage({
    channel: 'sample',
    message: 'later',
    replyTo: 3,
    silent: true,
    scheduleAt: '2030-01-01T09:00:00Z',
  });
  const scheduledFor: string | undefined = sent.scheduledFor;
  const waited = await owner.account.waitForMessage(
    { channel: 'sample', timeoutSeconds: 5 },
    { signal },
  );
  const answer: string | undefined = waited.message?.text;
  // @ts-expect-error A wait can end without a message.
  void waited.message.text;
  const raw = await owner.account.readApi({ method: 'help.GetConfig' });
  // @ts-expect-error The result of a named method has no known shape.
  void raw.result.date;
  // @ts-expect-error A named method that changes something requires explicit confirmation.
  void owner.account.callApi({ method: 'messages.ReadMentions', params: {} });
  void owner.account.setMember({
    channel: 'sample',
    user: 'person',
    // @ts-expect-error A member action is one of the declared words.
    action: 'kick',
    confirm: true,
  });
  const calls = await owner.activity.list({ changesOnly: true }, { signal });
  const callers: string[] = calls.entries.map((entry) => entry.caller);
  const host: string = (await owner.activity.overview()).host;
  const photo: string | null = (await owner.activity.photo({ peer: 'me' })).image;
  // @ts-expect-error A journal filter accepts only known outcomes.
  void owner.activity.list({ outcome: 'done' });
  // @ts-expect-error A caller label needs the application name.
  createStitchGramClient({ baseUrl, token, client: { version: '1.0.0' } });
  // @ts-expect-error An operator token does not select a test grant.
  void owner.test.status();

  const chatKey = await owner.keys.issue({
    name: 'Support',
    chats: ['sample', 123],
    writing: 'ask',
    maxWrites: null,
  });
  const everyChat: boolean = chatKey.key.chats === null;
  await owner.keys.update({ id: chatKey.key.id, writing: 'deny' });
  const pending: string[] = (await owner.keys.approvals()).map(
    (approval) => approval.operation,
  );
  // @ts-expect-error A key names its chats or opens all of them on purpose.
  void owner.keys.issue({ name: 'Support' });
  // @ts-expect-error Writing is one of the declared words.
  void owner.keys.issue({ name: 'Support', chats: null, writing: 'yes' });
  // @ts-expect-error The account of a key never changes.
  void owner.keys.update({ id: chatKey.key.id, account: '42' });

  const holder: StitchGramKeyClient = createStitchGramKeyClient({
    baseUrl,
    token: chatKey.token,
  });
  const own: string = (await holder.key.status()).name;
  const asked = await holder.key.approval(
    { id: '3f0c2f0e-7a0b-4a7f-9a56-1d2e3c4b5a69', waitSeconds: 5 },
    { signal },
  );
  const decided: boolean = asked.state === 'succeeded';
  await holder.account.sendMessage({ channel: 'sample', message: 'Hello' });
  // @ts-expect-error A key for chosen chats cannot search the account.
  void holder.account.searchGlobal({ query: 'sample' });
  // @ts-expect-error A key for chosen chats cannot call other Telegram methods.
  void holder.account.callApi({
    method: 'messages.ReadMentions',
    params: {},
    confirm: true,
  });
  // @ts-expect-error The holder cannot make keys.
  void holder.keys;
  // @ts-expect-error The holder cannot decide about its own write.
  void holder.key.decide;

  const request = { peer: '123', project: 'sample', subject: 'runner', task: 'fixture' };
  const draft: TestGrantDraft = { ...request, effectsAcknowledged: true };
  const issued = await owner.testAdmin.issue({ ...draft, botUsername: 'sample_bot' });
  // @ts-expect-error An operator identity is assigned after the grant draft.
  void ({ ...draft, operator: 'fixture' } satisfies TestGrantDraft);
  const grants = await owner.testAdmin.grants();
  await owner.testAdmin.grants({}, { signal });
  // @ts-expect-error Per-call options cannot override the operator credential.
  void owner.testAdmin.grants({}, { token });
  // @ts-expect-error The SDK does not offer automatic retries.
  void owner.account.iterMessages({ channel: 'sample' }, { retry: true });
  // @ts-expect-error The operator namespace is read-only.
  owner.account = createStitchGramClient({ baseUrl, token }).account;
  const ids: string[] = grants.map((grant) => grant.id);
  const id: string = issued.grant.id;
  const permanent = await owner.testAdmin.update({
    id,
    durationMinutes: null,
    effectsAcknowledged: true,
  });
  const end: number | null = permanent.expiresAt;
  // @ts-expect-error The bot of a grant never changes.
  void owner.testAdmin.update({ id, peer: '123', effectsAcknowledged: true });
  // @ts-expect-error Only the installed app changes the people list.
  void owner.recipients;
  const audit = await owner.testAdmin.audit({ id });
  const revoked: boolean = (await owner.testAdmin.revoke({ id })).ok;
  // @ts-expect-error Callers must acknowledge side effects.
  void owner.testAdmin.issue(request);
  // @ts-expect-error The numeric bot ID travels as a string.
  void owner.testAdmin.issue({ ...request, peer: 123, effectsAcknowledged: true });
  // @ts-expect-error A test client requires its own token.
  createStitchGramTestClient({ baseUrl });

  const runner: StitchGramTestClient = createStitchGramTestClient({
    baseUrl,
    token: issued.token,
  });
  const status = (await runner.test.status()) satisfies TestStatus;
  const connected: boolean = status.connection.connected;
  const actionKey = 'fixture_1';
  const receipt = (await runner.test.receipt({ actionKey })) satisfies TestReceipt;
  const action: TestPublicAction = { operation: 'message', messageId: 1 };
  const result = (await runner.test.run(
    { actionKey, action },
    { signal },
  )) satisfies TestResult;
  const button: TestPublicAction = {
    operation: 'click',
    messageId: 1,
    row: 0,
    col: 0,
    fingerprint: 'a'.repeat(64),
  };
  // @ts-expect-error Public actions cannot supply a relay's intent.
  void ({ ...button, pressIntent: 'b'.repeat(64) } satisfies TestPublicAction);
  const outcome: 'succeeded' | 'refused' | 'unknown' | 'running' = result.outcome;
  // @ts-expect-error A receipt may be absent.
  void receipt.receipt.outcome;
  // @ts-expect-error The runner cannot use account operations.
  void runner.account.iterDialogs();
  // @ts-expect-error The runner cannot read the journal.
  void runner.activity.list();
  // @ts-expect-error The runner cannot administer grants.
  void runner.testAdmin.grants();
  // @ts-expect-error A test action always requires a reconciliation key.
  void runner.test.run({ action: { operation: 'message', messageId: 1 } });
  // @ts-expect-error Only declared actions are available to the runner.
  void runner.test.run({ actionKey, action: { operation: 'delete' } });
  void runner.test.run({
    actionKey,
    // @ts-expect-error Button actions require the observed fingerprint.
    action: { operation: 'click', messageId: 1, row: 0, col: 0 },
  });

  return {
    cursor,
    writer,
    topicId,
    answersTo,
    messages,
    scheduledFor,
    answer,
    downloadedFiles,
    sure,
    wholePeriod,
    firstSaved,
    texts,
    callers,
    host,
    photo,
    ids,
    audit,
    revoked,
    end,
    everyChat,
    pending,
    own,
    decided,
    connected,
    outcome,
    input: telegramInputs.iterMessages.parse({ channel: 'sample' }),
    page: telegramOutputs.iterMessages.parse(page),
    downloaded: telegramOutputs.downloadMedia.parse(downloaded),
    grant: testGrantInput.parse(draft),
    status: testStatus.parse(status),
    receipt: testReceipt.parse(receipt),
    result: testResult.parse(result),
  };
}

function pauseAfter(error: StitchGramError) {
  const wait: number | undefined = error.retryAfterMs;
  const fields: readonly string[] | undefined = error.fields;
  const reason: string | undefined = error.reason;
  // @ts-expect-error Only some refusals ask for a pause.
  void (error.retryAfterMs satisfies number);
  const approvalId: string | undefined = error.approvalId;
  return { wait, fields, reason, approvalId };
}

void [consumer, pauseAfter, StitchGramError, telegramContract];
