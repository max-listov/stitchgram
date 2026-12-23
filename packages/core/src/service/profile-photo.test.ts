import { expect, test } from 'bun:test';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { chatWriteService } from './chat-write';

test('a chat without a profile photo is an error, not a path to a missing file', async () => {
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  let saved: string | Buffer = Buffer.alloc(0);
  Object.assign(client, {
    getEntity: async () => ({ className: 'User' }),
    downloadProfilePhoto: async () => saved,
  });
  const service = chatWriteService(client);
  const input = { channel: '512', file: '/fixture-photos/a.jpg' };
  await expect(service.downloadProfilePhoto(input)).rejects.toMatchObject({
    status: 404,
  });
  saved = input.file;
  expect(await service.downloadProfilePhoto(input)).toEqual({
    ok: true,
    file: input.file,
  });
  await client.destroy();
});
