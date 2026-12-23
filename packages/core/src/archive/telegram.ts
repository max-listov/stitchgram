import {
  type ArchiveSource,
  type SourceMessage,
  sourceMessageSchema,
} from '@stitchgram/shared/archive';
import bigInt from 'big-integer';
import { Api, type TelegramClient, utils } from 'teleproto';
import { FloodWaitError, RPCError } from 'teleproto/errors';
import { peer } from '../telegram/peer';
import { originalPhotoSize, photoSizeBytes } from './photo';
import { ExpiredReference, FloodDelay, retryTelegram } from './retry';

type Message = Api.Message | Api.MessageService;

export function serializeMessage(message: Message): SourceMessage {
  const document = message.document;
  const photo = message.photo;
  const filename = document?.attributes.find(
    (attribute) => attribute instanceof Api.DocumentAttributeFilename,
  );
  const audio = document?.attributes.find(
    (attribute) => attribute instanceof Api.DocumentAttributeAudio,
  );
  const video = document?.attributes.find(
    (attribute) => attribute instanceof Api.DocumentAttributeVideo,
  );
  const animated = document?.attributes.some(
    (attribute) => attribute instanceof Api.DocumentAttributeAnimated,
  );
  const suffix =
    filename instanceof Api.DocumentAttributeFilename
      ? filename.fileName.split('.').at(-1)?.toLowerCase()
      : undefined;
  const extension =
    suffix && /^[a-z0-9]{1,12}$/.test(suffix)
      ? suffix
      : message.voice
        ? 'ogg'
        : video
          ? 'mp4'
          : 'bin';
  const size = photo instanceof Api.Photo ? originalPhotoSize(photo) : undefined;
  const photoBytes = size ? photoSizeBytes(size) : undefined;
  const media = document
    ? {
        kind: message.voice
          ? 'voice'
          : animated
            ? 'animation'
            : video
              ? 'video'
              : audio
                ? 'audio'
                : 'document',
        mime: document.mimeType,
        extension,
        expectedBytes: document.size.toString(),
        duration:
          audio instanceof Api.DocumentAttributeAudio
            ? audio.duration
            : video instanceof Api.DocumentAttributeVideo
              ? video.duration
              : null,
      }
    : photo instanceof Api.Photo
      ? {
          kind: 'photo',
          mime: 'image/jpeg',
          extension: 'jpg',
          expectedBytes: photoBytes === undefined ? null : String(photoBytes),
          duration: null,
        }
      : message.media instanceof Api.MessageMediaUnsupported ||
          message.media instanceof Api.MessageMediaPaidMedia
        ? {
            kind: 'unsupported',
            mime: 'application/octet-stream',
            extension: 'bin',
            expectedBytes: null,
            duration: null,
          }
        : null;
  return sourceMessageSchema.parse({
    id: message.id,
    date: message.date,
    text: message.message ?? '',
    groupedId: message.groupedId?.toString() ?? null,
    observedAt: new Date().toISOString(),
    raw: JSON.parse(
      JSON.stringify(message, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      ),
    ),
    media,
  });
}

async function telegramCall<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof FloodWaitError) throw new FloodDelay(error.seconds);
    if (error instanceof RPCError && error.errorMessage.startsWith('FILE_REFERENCE'))
      throw new ExpiredReference(error.errorMessage);
    throw error;
  }
}

/** Telegram answers with an empty message for one that no longer exists. The library's own reader hides that answer. */
async function readSaved(
  client: TelegramClient,
  input: Api.TypeInputPeer,
  ids: readonly number[],
) {
  const chat = await client.getPeerId(input);
  const id = ids.map((item) => new Api.InputMessageID({ id: item }));
  const answer = await retryTelegram(() =>
    telegramCall<Api.messages.TypeMessages>(() =>
      client.invoke(
        input instanceof Api.InputPeerChannel
          ? new Api.channels.GetMessages({
              channel: new Api.InputChannel({
                channelId: input.channelId,
                accessHash: input.accessHash,
              }),
              id,
            })
          : new Api.messages.GetMessages({ id }),
      ),
    ),
  );
  if (answer instanceof Api.messages.MessagesNotModified)
    throw new Error('MESSAGES_NOT_RETURNED');
  const messages: SourceMessage[] = [];
  const deleted: number[] = [];
  for (const message of answer.messages) {
    if (message instanceof Api.MessageEmpty) deleted.push(message.id);
    // Outside channels an ID is counted across the whole account.
    else if (utils.getPeerId(message.peerId) === chat)
      messages.push(serializeMessage(message));
  }
  return { messages, deleted };
}

export async function telegramSource(
  client: TelegramClient,
  channel: string,
  replyTo?: number,
): Promise<ArchiveSource> {
  const entity = await peer(client, channel);
  const input = await client.getInputEntity(entity);
  const resolved = await client.getEntity(input);
  const title =
    'title' in resolved
      ? resolved.title
      : 'firstName' in resolved
        ? (resolved.firstName ?? channel)
        : channel;
  return {
    channel: `${await client.getPeerId(input)}${replyTo === undefined ? '' : `#replies:${replyTo}`}`,
    ...(input instanceof Api.InputPeerChannel
      ? {}
      : { account: async () => String((await client.getMe()).id) }),
    title: replyTo === undefined ? title : `${title} — discussion ${replyTo}`,
    // A discussion's messages belong to another chat, so their IDs mean something else here.
    ...(replyTo === undefined
      ? { read: (ids: readonly number[]) => readSaved(client, input, ids) }
      : {}),
    async page(offsetId, limit, headId) {
      const result = await retryTelegram(() =>
        telegramCall(() =>
          client.getMessages(input, {
            offsetId: offsetId || (headId > 0 ? headId + 1 : 0),
            limit,
            replyTo,
          }),
        ),
      );
      return {
        messages: result
          .filter(
            (message) =>
              message.className === 'Message' || message.className === 'MessageService',
          )
          .map(serializeMessage),
        total: result.total ?? null,
      };
    },
    async download(id, path) {
      const hydrate = async () => {
        const messages = await retryTelegram(() =>
          telegramCall(() =>
            client.getMessages(
              input,
              replyTo === undefined
                ? { ids: [id] }
                : { replyTo, offsetId: id + 1, limit: 1 },
            ),
          ),
        );
        const message = messages.at(0);
        if (
          !message ||
          message.id !== id ||
          (message.className !== 'Message' && message.className !== 'MessageService')
        )
          throw new Error(`MESSAGE_UNAVAILABLE: ${id}`);
        return message;
      };
      let message = await hydrate();
      await retryTelegram(
        () =>
          telegramCall(async () => {
            const photo = message.document ? undefined : message.photo;
            const size =
              photo instanceof Api.Photo ? originalPhotoSize(photo) : undefined;
            if (photo instanceof Api.Photo && !size)
              throw new Error(`MEDIA_UNAVAILABLE: ${id}`);
            const result =
              photo instanceof Api.Photo && size
                ? await client.downloadFile(
                    new Api.InputPhotoFileLocation({
                      id: photo.id,
                      accessHash: photo.accessHash,
                      fileReference: photo.fileReference,
                      thumbSize: size.type,
                    }),
                    {
                      outputFile: path,
                      dcId: photo.dcId,
                      fileSize: bigInt(photoSizeBytes(size)),
                    },
                  )
                : await client.downloadMedia(message, { outputFile: path });
            if (result === undefined) throw new Error(`MEDIA_UNAVAILABLE: ${id}`);
          }),
        {
          refresh: async () => {
            message = await hydrate();
          },
        },
      );
    },
  };
}
