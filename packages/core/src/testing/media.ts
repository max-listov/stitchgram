import { createHash, randomBytes } from 'node:crypto';
import type { testAction } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api, type TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { originalPhotoSize, photoSizeBytes } from '../archive/photo';
import { richMessageContent } from './rich-message';
import { TestRefusal } from './store';

export const mediaBytes = 7 * 1024 * 1024;
const previewBytes = 512_000;
const partBytes = 512 * 1024;
type Upload = Extract<z.infer<typeof testAction>, { operation: 'upload' }>;
const bounded = (signal?: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]);

export async function uploadedMedia(
  client: TelegramClient,
  a: Upload,
  current: () => unknown,
  signal?: AbortSignal,
) {
  const bytes = Buffer.from(a.base64, 'base64');
  if (!bytes.length || bytes.length > mediaBytes || bytes.toString('base64') !== a.base64)
    throw new TestRefusal('MEDIA_TOO_LARGE_OR_INVALID');
  const attributes: Api.TypeDocumentAttribute[] = [
    new Api.DocumentAttributeFilename({ fileName: a.fileName }),
  ];
  if (a.kind === 'audio' || a.kind === 'voice') {
    if (a.duration === undefined || !Number.isInteger(a.duration))
      throw new TestRefusal('MEDIA_METADATA_REQUIRED');
    attributes.push(
      new Api.DocumentAttributeAudio({
        duration: a.duration,
        voice: a.kind === 'voice',
      }),
    );
  }
  if (a.kind === 'video' || a.kind === 'videoNote') {
    if (a.duration === undefined || a.width === undefined || a.height === undefined)
      throw new TestRefusal('MEDIA_METADATA_REQUIRED');
    attributes.push(
      new Api.DocumentAttributeVideo({
        duration: a.duration,
        w: a.width,
        h: a.height,
        roundMessage: a.kind === 'videoNote',
      }),
    );
  }
  const id = bigInt(randomBytes(7).toString('hex'), 16);
  const parts = Math.ceil(bytes.length / partBytes);
  for (let part = 0; part < parts; part++) {
    current();
    const accepted = await client.invoke(
      new Api.upload.SaveFilePart({
        fileId: id,
        filePart: part,
        bytes: bytes.subarray(part * partBytes, (part + 1) * partBytes),
      }),
      undefined,
      {
        abortSignal: bounded(signal),
        maxRetryCount: 0,
        floodSleepThreshold: 0,
      },
    );
    if (!accepted) throw new TestRefusal('MEDIA_UPLOAD_REFUSED');
  }
  current();
  const file = new Api.InputFile({
    id,
    parts,
    name: a.fileName,
    md5Checksum: createHash('md5').update(bytes).digest('hex'),
  });
  return a.kind === 'photo'
    ? new Api.InputMediaUploadedPhoto({ file })
    : new Api.InputMediaUploadedDocument({
        file,
        mimeType: a.mime,
        attributes,
        forceFile: a.kind === 'document',
      });
}

function selectedAttachment(message: Api.Message, fingerprint?: string) {
  if (fingerprint !== undefined) {
    const attachment = richMessageContent(message)?.attachments.get(fingerprint);
    if (!attachment) throw new TestRefusal('STALE_MEDIA');
    return attachment;
  }
  if (
    message.media instanceof Api.MessageMediaPhoto &&
    message.media.photo instanceof Api.Photo
  )
    return message.media.photo;
  if (
    message.media instanceof Api.MessageMediaDocument &&
    message.media.document instanceof Api.Document
  )
    return message.media.document;
  throw new TestRefusal('MEDIA_TYPE_DENIED');
}

export async function downloadScopedMedia(
  client: TelegramClient,
  message: Api.Message,
  options: { original?: boolean; fingerprint?: string },
  current: () => unknown,
  signal?: AbortSignal,
) {
  const attachment = selectedAttachment(message, options.fingerprint);
  const byteLimit = options.original ? mediaBytes : previewBytes;
  let mime: string;
  let fileName: string | undefined;
  let expected: number;
  let location: Api.TypeInputFileLocation;
  let dcId: number;
  if (attachment instanceof Api.Document) {
    if (!options.original) throw new TestRefusal('MEDIA_TYPE_DENIED');
    if (attachment.size.greater(byteLimit)) throw new TestRefusal('MEDIA_TOO_LARGE');
    expected = attachment.size.toJSNumber();
    mime = attachment.mimeType;
    fileName = attachment.attributes.find(
      (a) => a instanceof Api.DocumentAttributeFilename,
    )?.fileName;
    location = new Api.InputDocumentFileLocation({
      id: attachment.id,
      accessHash: attachment.accessHash,
      fileReference: attachment.fileReference,
      thumbSize: '',
    });
    dcId = attachment.dcId;
  } else {
    const selected = options.original
      ? originalPhotoSize(attachment)
      : attachment.sizes
          .filter(
            (size) =>
              size instanceof Api.PhotoSize || size instanceof Api.PhotoSizeProgressive,
          )
          .filter((size) => photoSizeBytes(size) > 0 && photoSizeBytes(size) <= byteLimit)
          .sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (!selected)
      throw new TestRefusal(options.original ? 'MEDIA_UNAVAILABLE' : 'MEDIA_TOO_LARGE');
    expected = photoSizeBytes(selected);
    if (expected > byteLimit) throw new TestRefusal('MEDIA_TOO_LARGE');
    mime = 'image/jpeg';
    location = new Api.InputPhotoFileLocation({
      id: attachment.id,
      accessHash: attachment.accessHash,
      fileReference: attachment.fileReference,
      thumbSize: selected.type,
    });
    dcId = attachment.dcId;
  }
  if (expected <= 0 || expected > byteLimit) throw new TestRefusal('MEDIA_UNAVAILABLE');
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < expected) {
    current();
    const part = await client.invoke(
      new Api.upload.GetFile({
        location,
        offset: bigInt(length),
        limit: partBytes,
        cdnSupported: false,
      }),
      dcId,
      {
        abortSignal: bounded(signal),
        maxRetryCount: 0,
        floodSleepThreshold: 0,
      },
    );
    current();
    if (!(part instanceof Api.upload.File) || part.bytes.length === 0)
      throw new TestRefusal('MEDIA_INCOMPLETE');
    length += part.bytes.length;
    if (part.bytes.length > partBytes || length > expected || length > byteLimit)
      throw new TestRefusal('MEDIA_TOO_LARGE_OR_INVALID');
    chunks.push(part.bytes);
  }
  return { mime, base64: Buffer.concat(chunks).toString('base64'), fileName };
}
