/** A chat of messages with files, for tests of downloads. Nothing leaves the computer. */
import { spyOn } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { TotalList } from 'teleproto/Helpers';
import { StringSession } from 'teleproto/sessions';

export function photoMessage(id: number, peerUserId: number, payload: Buffer, text = '') {
  const photo = new Api.Photo({
    id: bigInt(id),
    accessHash: bigInt(id * 10),
    fileReference: Buffer.alloc(0),
    date: 1_700_000_000 + id,
    dcId: 2,
    sizes: [new Api.PhotoSize({ type: 'y', w: 640, h: 480, size: payload.length })],
  });
  return new Api.Message({
    id,
    date: 1_700_000_000 + id,
    peerId: new Api.PeerUser({ userId: bigInt(peerUserId) }),
    message: text,
    media: new Api.MessageMediaPhoto({ photo }),
  });
}

export function documentMessage(
  id: number,
  peerUserId: number,
  payload: Buffer,
  fileName: string,
  mimeType: string,
  text = '',
) {
  const document = new Api.Document({
    id: bigInt(id),
    accessHash: bigInt(id * 10),
    fileReference: Buffer.alloc(0),
    date: 1_700_000_000 + id,
    mimeType,
    size: bigInt(payload.length),
    dcId: 2,
    attributes: [new Api.DocumentAttributeFilename({ fileName })],
  });
  return new Api.Message({
    id,
    date: 1_700_000_000 + id,
    peerId: new Api.PeerUser({ userId: bigInt(peerUserId) }),
    message: text,
    media: new Api.MessageMediaDocument({ document }),
  });
}

export function textMessage(id: number, peerUserId: number, text: string) {
  return new Api.Message({
    id,
    date: 1_700_000_000 + id,
    peerId: new Api.PeerUser({ userId: bigInt(peerUserId) }),
    message: text,
  });
}

export function outputFilePath(params: unknown): string | undefined {
  if (typeof params === 'string') return params;
  if (
    typeof params === 'object' &&
    params !== null &&
    'outputFile' in params &&
    typeof params.outputFile === 'string'
  ) {
    return params.outputFile;
  }
  return undefined;
}

export function createFixtureClient(
  peerUserId: number,
  messages: Map<number, { message: Api.Message; payload?: Buffer }>,
) {
  const entity = new Api.User({ id: bigInt(peerUserId), firstName: 'Fixture' });
  class FixtureClient extends TelegramClient {
    override getEntity(input: EntityLike): Promise<Entity>;
    override getEntity(input: EntityLike[]): Promise<Entity[]>;
    override async getEntity(
      input: EntityLike | EntityLike[],
    ): Promise<Entity | Entity[]> {
      return Array.isArray(input) ? input.map(() => entity) : entity;
    }
  }
  const client = new FixtureClient(new StringSession(''), 1, 'fixture', {});
  Object.defineProperty(client, 'connected', { get: () => true });
  const inputPeer = new Api.InputPeerUser({
    userId: bigInt(peerUserId),
    accessHash: bigInt(1),
  });
  const getInputEntity = spyOn(client, 'getInputEntity').mockResolvedValue(inputPeer);
  const getPeerId = spyOn(client, 'getPeerId').mockResolvedValue(String(peerUserId));
  const getMessages = spyOn(client, 'getMessages').mockImplementation(
    async (_entity, params) => {
      const ids = Array.isArray(params?.ids) ? params.ids : [];
      const found = new TotalList<Api.Message>();
      for (const rawId of ids) {
        const id = typeof rawId === 'number' ? rawId : Number(rawId);
        const entry = messages.get(id);
        if (entry) found.push(entry.message);
      }
      return found;
    },
  );
  const downloadFile = spyOn(client, 'downloadFile').mockImplementation(
    async (location, params) => {
      if (!(location instanceof Api.InputPhotoFileLocation))
        throw new Error('Unexpected photo location');
      const entry = messages.get(Number(location.id));
      const dest = outputFilePath(params);
      if (!entry?.payload || !dest) return undefined;
      await writeFile(dest, entry.payload);
      return dest;
    },
  );
  const downloadMedia = spyOn(client, 'downloadMedia').mockImplementation(
    async (msg, params) => {
      const entry = msg instanceof Api.Message ? messages.get(msg.id) : undefined;
      const dest = outputFilePath(params);
      if (!entry?.payload || !dest) return undefined;
      await writeFile(dest, entry.payload);
      return dest;
    },
  );
  return {
    client,
    spies: {
      getInputEntity,
      getPeerId,
      getMessages,
      downloadFile,
      downloadMedia,
    },
    async cleanup() {
      getInputEntity.mockRestore();
      getPeerId.mockRestore();
      getMessages.mockRestore();
      downloadFile.mockRestore();
      downloadMedia.mockRestore();
      await client.destroy();
    },
  };
}
