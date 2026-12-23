import { expect, spyOn, test } from 'bun:test';
import { testAction } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { buttonNavigation, safeNavigation } from '../telegram/buttons';
import { downloadScopedMedia, mediaBytes, uploadedMedia } from './media';

test('upload bytes never become a host path or URL; real SDK file handles and media attributes are explicit', async () => {
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  const uploaded = spyOn(client, 'invoke').mockImplementation(
    async (request, _, options) => {
      expect(request).toBeInstanceOf(Api.upload.SaveFilePart);
      if (!(request instanceof Api.upload.SaveFilePart)) throw new Error('fixture');
      expect(request.bytes.toString()).toBe('fixture');
      expect(options?.abortSignal).toBeInstanceOf(AbortSignal);
      expect(options?.maxRetryCount).toBe(0);
      return true;
    },
  );
  const action = testAction.parse({
    operation: 'upload',
    fileName: 'fixture.ogg',
    base64: Buffer.from('fixture').toString('base64'),
    mime: 'audio/ogg',
    kind: 'voice',
    duration: 1,
  });
  if (action.operation !== 'upload') throw new Error('fixture');
  const media = await uploadedMedia(client, action, () => undefined);
  expect(media).toBeInstanceOf(Api.InputMediaUploadedDocument);
  if (!(media instanceof Api.InputMediaUploadedDocument)) throw new Error('fixture');
  expect(
    media.attributes.some((a) => a instanceof Api.DocumentAttributeAudio && a.voice),
  ).toBe(true);
  expect(testAction.safeParse({ ...action, fileName: '/etc/passwd' }).success).toBe(
    false,
  );
  expect(
    testAction.safeParse({ ...action, base64: 'https://example.com/file' }).success,
  ).toBe(false);
  await expect(
    uploadedMedia(client, action, () => {
      throw new Error('GRANT_REVOKED');
    }),
  ).rejects.toThrow('GRANT_REVOKED');
  expect(uploaded).toHaveBeenCalledTimes(1);
});

test('original document download exceeds one chunk, validates exact size and refuses overflow or revocation', async () => {
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  let size = 1024 * 1024;
  const message = () =>
    new Api.Message({
      id: 12,
      date: 1700000000,
      peerId: new Api.PeerUser({ userId: bigInt(123) }),
      message: '',
      media: new Api.MessageMediaDocument({
        document: new Api.Document({
          id: bigInt(1),
          accessHash: bigInt(1),
          fileReference: Buffer.alloc(0),
          date: 1700000000,
          mimeType: 'video/mp4',
          size: bigInt(size),
          thumbs: [],
          dcId: 1,
          attributes: [new Api.DocumentAttributeFilename({ fileName: 'fixture.mp4' })],
        }),
      }),
    });
  spyOn(client, 'invoke').mockImplementation(async (request, _, options) => {
    expect(request).toBeInstanceOf(Api.upload.GetFile);
    expect(options?.abortSignal).toBeInstanceOf(AbortSignal);
    if (!(request instanceof Api.upload.GetFile)) throw new Error('fixture');
    return new Api.upload.File({
      type: new Api.storage.FileMp4(),
      mtime: 1700000000,
      bytes:
        request.offset.toJSNumber() < 1024 * 1024
          ? Buffer.alloc(512 * 1024)
          : Buffer.alloc(0),
    });
  });
  const original = await downloadScopedMedia(
    client,
    message(),
    { original: true },
    () => undefined,
  );
  expect(Buffer.from(original.base64, 'base64')).toHaveLength(size);
  expect(original.mime).toBe('video/mp4');
  size++;
  await expect(
    downloadScopedMedia(client, message(), { original: true }, () => undefined),
  ).rejects.toThrow('MEDIA_INCOMPLETE');
  size = mediaBytes + 1;
  await expect(
    downloadScopedMedia(client, message(), { original: true }, () => undefined),
  ).rejects.toThrow('MEDIA_TOO_LARGE');
  size = 1;
  await expect(
    downloadScopedMedia(client, message(), { original: true }, () => {
      throw new Error('GRANT_REVOKED');
    }),
  ).rejects.toThrow('GRANT_REVOKED');
});

test('navigation is inert HTTP(S) metadata; executable schemes and URL credentials are denied', () => {
  expect(safeNavigation('javascript:alert(1)')).toBeUndefined();
  expect(safeNavigation('file:///etc/passwd')).toBeUndefined();
  expect(safeNavigation('https://user:password@example.com')).toBeUndefined();
  expect(
    buttonNavigation(
      new Api.KeyboardInlineButton({
        text: 'Login',
        type: new Api.InlineButtonTypeUrl({
          url: 'https://example.com/auth?token=fixture',
        }),
      }),
    ),
  ).toEqual({ url: 'https://example.com/auth?token=fixture' });
});

test('caller cancellation reaches a pending upload/download RPC', async () => {
  const client = new TelegramClient(new StringSession(''), 1, 'fixture', {});
  const invoke = spyOn(client, 'invoke').mockImplementation(
    async (_, __, options) =>
      new Promise((_, reject) => {
        const signal = options?.abortSignal;
        if (!signal) {
          reject(new Error('missing signal'));
          return;
        }
        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        signal.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      }),
  );
  const action = testAction.parse({
    operation: 'upload',
    fileName: 'fixture.txt',
    base64: 'eA==',
    mime: 'text/plain',
    kind: 'document',
  });
  if (action.operation !== 'upload') throw new Error('fixture');
  const abort = new AbortController();
  const pending = uploadedMedia(client, action, () => undefined, abort.signal);
  abort.abort();
  await expect(pending).rejects.toThrow('aborted');
  expect(invoke).toHaveBeenCalledTimes(1);
});

test('the advertised seven MiB boundary passes schema with linear base64 validation', () => {
  const base64 = Buffer.alloc(mediaBytes, 120).toString('base64');
  expect(
    testAction.safeParse({
      operation: 'upload',
      fileName: 'fixture.bin',
      kind: 'document',
      mime: 'application/octet-stream',
      base64,
    }).success,
  ).toBe(true);
  expect(
    testAction.safeParse({
      operation: 'upload',
      fileName: 'fixture.bin',
      kind: 'document',
      mime: 'application/octet-stream',
      base64: `${base64}AAAA`,
    }).success,
  ).toBe(false);
});
