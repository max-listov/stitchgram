import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { telegramInputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import {
  fixture,
  inChannel,
  offlineClient,
  textMessage,
  withFriend,
} from '../testing/fixture-client';
import { archiveService } from './archive';

const root = mkdtempSync(join(tmpdir(), 'stitchgram-archive-service-'));
afterAll(() => rmSync(root, { recursive: true }));
const folder = (name: string) => {
  const dir = join(root, name);
  mkdirSync(dir);
  return dir;
};
const answer = (messages: Api.TypeMessage[]) =>
  new Api.messages.Messages({
    messages,
    topics: [],
    chats: [fixture.channel],
    users: [fixture.friend],
  });
/** One message, and after it the end of the history. */
const telegram =
  (peerId: Api.TypePeer, saved: () => Api.TypeMessage[]) => (request: Api.AnyRequest) => {
    if (request instanceof Api.messages.GetHistory)
      return answer(request.offsetId === 1 ? [] : [textMessage(1, peerId, 'Saved')]);
    if (
      request instanceof Api.messages.GetMessages ||
      request instanceof Api.channels.GetMessages
    )
      return answer(saved());
    return undefined;
  };
const save = (dir: string, channel: string) =>
  telegramInputs.archiveChannel.parse({ dir, channel });

test('messages that Telegram did not answer about make the refresh incomplete', async () => {
  const dir = folder('unread');
  let saved: Api.TypeMessage[] = [];
  await using offline = offlineClient(telegram(inChannel, () => saved));
  const service = archiveService(offline.client);
  expect(await service.archiveChannel(save(dir, 'harbour_news'))).toMatchObject({
    complete: true,
    messages: 1,
  });
  await expect(
    service.refreshArchive({ dir, channel: 'harbour_news' }),
  ).rejects.toMatchObject({ code: 'ARCHIVE_INCOMPLETE', status: 422 });
  saved = [textMessage(1, inChannel, 'Saved')];
  expect(await service.refreshArchive({ dir, channel: 'harbour_news' })).toMatchObject({
    complete: true,
    changes: { unread: 0 },
  });
});

test('another account cannot continue the archive of a private chat', async () => {
  const dir = folder('private');
  const reply = telegram(withFriend, () => [new Api.MessageEmpty({ id: 1 })]);
  await using owner = offlineClient(reply);
  await using other = offlineClient(
    reply,
    new Api.User({
      id: bigInt(43),
      accessHash: bigInt(1),
      self: true,
      firstName: 'Work',
    }),
  );
  expect(
    await archiveService(owner.client).archiveChannel(save(dir, 'nina_example')),
  ).toMatchObject({ complete: true });
  const record = () => readFileSync(join(dir, 'messages/1/message.json'), 'utf8');
  const before = record();
  const service = archiveService(other.client);
  for (const pass of [
    () => service.refreshArchive({ dir, channel: 'nina_example' }),
    () => service.archiveChannel(save(dir, 'nina_example')),
  ])
    await expect(pass()).rejects.toMatchObject({
      code: 'REQUEST_REFUSED',
      status: 409,
      message: expect.stringContaining('Another account'),
    });
  expect(record()).toBe(before);
  expect(
    await archiveService(owner.client).refreshArchive({ dir, channel: 'nina_example' }),
  ).toMatchObject({ deleted: 1 });
});
