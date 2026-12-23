import { expect, spyOn, test } from 'bun:test';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { telegramContract, telegramOutputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { createHttpClient } from 'stitchkit';
import { createCliInvoker } from 'stitchkit/cli';
import { AppError } from 'stitchkit/contract';
import { withExclusiveLock } from 'stitchkit/files';
import { implementRemote } from 'stitchkit/remote';
import { createHandler } from 'stitchkit/server';
import { Api, TelegramClient } from 'teleproto';
import type { Entity, EntityLike } from 'teleproto/define';
import { TotalList } from 'teleproto/Helpers';
import { StringSession } from 'teleproto/sessions';
import { z } from 'zod';
import { readMeta } from '../content/meta';
import { principalPolicy } from '../server/principal';
import { telegramSurface } from '../server/surface';
import { contentService } from './content';
import { telegramService } from './telegram';

const rpcSchema = z.object({
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.record(z.string(), z.unknown()).optional(),
});

function photoMessage(id: number, peerUserId: number, payload: Buffer, text = '') {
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

function documentMessage(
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

function textMessage(id: number, peerUserId: number, text: string) {
  return new Api.Message({
    id,
    date: 1_700_000_000 + id,
    peerId: new Api.PeerUser({ userId: bigInt(peerUserId) }),
    message: text,
  });
}

function outputFilePath(params: unknown): string | undefined {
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

function createFixtureClient(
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

async function rpc(
  fetch: (request: Request) => Promise<Response>,
  method: string,
  params: Record<string, unknown>,
) {
  const response = await fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        authorization: 'Bearer fixture-secret',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const text = await response.text();
  const body = response.headers.get('content-type')?.includes('text/event-stream')
    ? text
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6)
    : text;
  return {
    status: response.status,
    body: body ? rpcSchema.parse(JSON.parse(body)) : undefined,
  };
}

test('downloadMedia batches into the same folder keep previous batch files and meta.json under message-id names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-download-batches-'));
  const p101 = Buffer.from('photo-101-bytes');
  const p102 = Buffer.from('video-102-payload-bytes');
  const p201 = Buffer.from('photo-201-different-bytes');
  const p202 = Buffer.from('voice-202-audio');
  const messages = new Map([
    [101, { message: photoMessage(101, 500, p101, 'Batch 1 photo'), payload: p101 }],
    [
      102,
      {
        message: documentMessage(102, 500, p102, 'clip.mp4', 'video/mp4'),
        payload: p102,
      },
    ],
    [201, { message: photoMessage(201, 500, p201, 'Batch 2 photo'), payload: p201 }],
    [
      202,
      {
        message: documentMessage(202, 500, p202, 'note.ogg', 'audio/ogg'),
        payload: p202,
      },
    ],
    [203, { message: textMessage(203, 500, 'Text only message') }],
  ]);
  const fixture = createFixtureClient(500, messages);
  try {
    const service = contentService(fixture.client);
    const first = await service.downloadMedia({
      channel: '500',
      messageIds: [101, 102, 101],
      dir,
    });
    expect(first).toEqual({
      ok: true,
      media: 2,
      files: ['101.jpg', '102.mp4'],
      dir,
      text: 'Batch 1 photo',
    });

    const second = await service.downloadMedia({
      channel: '500',
      messageIds: [201, 202],
      dir,
    });
    expect(second).toEqual({
      ok: true,
      media: 2,
      files: ['201.jpg', '202.ogg'],
      dir,
      text: 'Batch 2 photo',
    });

    // Overlapping repeat with identical content + a new text-only message succeeds without duplicates.
    const overlap = await service.downloadMedia({
      channel: '500',
      messageIds: [102, 201, 203],
      dir,
    });
    expect(overlap).toEqual({
      ok: true,
      media: 2,
      files: ['102.mp4', '201.jpg'],
      dir,
      text: 'Batch 2 photo',
    });

    const entries = (await readdir(dir)).sort();
    expect(entries).toEqual(['101.jpg', '102.mp4', '201.jpg', '202.ogg', 'meta.json']);
    expect(await readFile(join(dir, '101.jpg'))).toEqual(p101);
    expect(await readFile(join(dir, '102.mp4'))).toEqual(p102);
    expect(await readFile(join(dir, '201.jpg'))).toEqual(p201);
    expect(await readFile(join(dir, '202.ogg'))).toEqual(p202);

    const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'));
    expect(meta.channel).toBe('500');
    expect(meta.media).toEqual(['101.jpg', '102.mp4', '201.jpg', '202.ogg']);
    expect(meta.hasMedia).toBe(true);
    expect(meta.originalMessages.map((m: { id: number }) => m.id)).toEqual([
      101, 102, 201, 202, 203,
    ]);
  } finally {
    await fixture.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});

test('downloadMedia refuses colliding filenames with different size, different hash, or non-regular target without modifying the folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-download-conflict-'));
  const p101 = Buffer.from('photo-101-bytes');
  const p201 = Buffer.from('photo-201-original');
  const p202 = Buffer.from('voice-202-exact');
  const p203 = Buffer.from('photo-203-new-file');
  const messages = new Map([
    [101, { message: photoMessage(101, 500, p101), payload: p101 }],
    [201, { message: photoMessage(201, 500, p201), payload: p201 }],
    [
      202,
      {
        message: documentMessage(202, 500, p202, 'note.ogg', 'audio/ogg'),
        payload: p202,
      },
    ],
    [203, { message: photoMessage(203, 500, p203), payload: p203 }],
  ]);
  const fixture = createFixtureClient(500, messages);
  try {
    const service = contentService(fixture.client);
    await service.downloadMedia({ channel: '500', messageIds: [101], dir });
    const metaBefore = await readFile(join(dir, 'meta.json'), 'utf8');

    // 1. Different byte length fails in preflight without calling Telegram download.
    const foreignSmall = Buffer.from('short');
    await writeFile(join(dir, '201.jpg'), foreignSmall);
    const downloadsBefore = fixture.spies.downloadFile.mock.calls.length;
    await expect(
      service.downloadMedia({ channel: '500', messageIds: [201], dir }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      retryable: false,
      details: { file: '201.jpg', reason: 'content_mismatch', messageId: 201 },
    });
    expect(fixture.spies.downloadFile.mock.calls.length).toBe(downloadsBefore);
    expect(await readFile(join(dir, '201.jpg'))).toEqual(foreignSmall);
    expect(await readFile(join(dir, 'meta.json'), 'utf8')).toBe(metaBefore);

    // 2. Same byte length but different bytes mid-batch fails and commits neither file.
    const foreignSameSize = Buffer.from('OTHER-202-exact');
    expect(foreignSameSize.length).toBe(p202.length);
    await writeFile(join(dir, '202.ogg'), foreignSameSize);
    await expect(
      service.downloadMedia({ channel: '500', messageIds: [203, 202], dir }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      retryable: false,
      details: { file: '202.ogg', reason: 'content_mismatch', messageId: 202 },
    });
    expect(await readFile(join(dir, '202.ogg'))).toEqual(foreignSameSize);
    expect(await readFile(join(dir, 'meta.json'), 'utf8')).toBe(metaBefore);
    expect((await readdir(dir)).sort()).toEqual([
      '101.jpg',
      '201.jpg',
      '202.ogg',
      'meta.json',
    ]);

    // 3. Symlink or directory at target media path is refused without following or overwriting.
    await rm(join(dir, '201.jpg'));
    await symlink(join(dir, '101.jpg'), join(dir, '201.jpg'));
    await expect(
      service.downloadMedia({ channel: '500', messageIds: [201], dir }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      details: { file: '201.jpg', reason: 'not_regular_file', messageId: 201 },
    });
    expect((await lstat(join(dir, '201.jpg'))).isSymbolicLink()).toBe(true);

    await mkdir(join(dir, '203.jpg'));
    await expect(
      service.downloadMedia({ channel: '500', messageIds: [203], dir }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      details: { file: '203.jpg', reason: 'not_regular_file', messageId: 203 },
    });
  } finally {
    await fixture.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});

test('downloadMedia rejects cross-peer, corrupt, non-regular meta.json, file-as-dir, and concurrent lock; merges legacy meta.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stitchgram-download-meta-'));
  const p101 = Buffer.from('photo-101-bytes');
  const messages = new Map([
    [101, { message: photoMessage(101, 500, p101, 'Hello'), payload: p101 }],
  ]);
  const fixture = createFixtureClient(500, messages);
  try {
    const service = contentService(fixture.client);

    // Different peer meta.json -> peer_mismatch.
    const peerDir = join(root, 'peer-conflict');
    await mkdir(peerDir);
    await writeFile(
      join(peerDir, 'meta.json'),
      JSON.stringify({
        channel: '999',
        media: ['10.jpg'],
        originalMessages: [{ id: 10 }],
      }),
    );
    await expect(
      service.downloadMedia({ channel: '500', messageIds: [101], dir: peerDir }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      details: { file: 'meta.json', reason: 'peer_mismatch' },
    });
    expect((await readdir(peerDir)).sort()).toEqual(['meta.json']);

    // Incompatible / corrupt meta.json -> invalid_metadata.
    for (const [name, content] of [
      ['corrupt', '{not-json'],
      ['unrelated', JSON.stringify({ tool: 'other', version: 1 })],
    ] as const) {
      const badDir = join(root, name);
      await mkdir(badDir);
      await writeFile(join(badDir, 'meta.json'), content);
      await expect(
        service.downloadMedia({ channel: '500', messageIds: [101], dir: badDir }),
      ).rejects.toMatchObject({
        code: 'MEDIA_FILE_CONFLICT',
        status: 409,
        details: { file: 'meta.json', reason: 'invalid_metadata' },
      });
      expect(await readFile(join(badDir, 'meta.json'), 'utf8')).toBe(content);
    }

    // Symlink meta.json -> not_regular_file.
    const linkDir = join(root, 'link-meta');
    await mkdir(linkDir);
    await writeFile(join(root, 'outside.json'), '{}');
    await symlink(join(root, 'outside.json'), join(linkDir, 'meta.json'));
    await expect(
      service.downloadMedia({ channel: '500', messageIds: [101], dir: linkDir }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      details: { file: 'meta.json', reason: 'not_regular_file' },
    });

    // Target path is a regular file -> not_directory.
    const filePath = join(root, 'not-a-dir');
    await writeFile(filePath, 'plain');
    await expect(
      service.downloadMedia({
        channel: '500',
        messageIds: [101],
        dir: filePath,
      }),
    ).rejects.toMatchObject({
      code: 'MEDIA_FILE_CONFLICT',
      status: 409,
      details: { file: '.', reason: 'not_directory' },
    });

    // Legacy meta.json (without channel) merges cleanly without losing old files.
    const legacyDir = join(root, 'legacy');
    await mkdir(legacyDir);
    await writeFile(join(legacyDir, '1.jpg'), Buffer.from('legacy-batch-1'));
    await writeFile(
      join(legacyDir, 'meta.json'),
      JSON.stringify({
        id: 10,
        text: 'Legacy first',
        media: ['1.jpg'],
        hasMedia: true,
        originalMessages: [{ id: 10, message: 'Legacy first' }],
      }),
    );
    const merged = await service.downloadMedia({
      channel: '500',
      messageIds: [101],
      dir: legacyDir,
    });
    expect(merged.files).toEqual(['101.jpg']);
    expect((await readdir(legacyDir)).sort()).toEqual(['1.jpg', '101.jpg', 'meta.json']);
    const legacyMeta = JSON.parse(await readFile(join(legacyDir, 'meta.json'), 'utf8'));
    expect(legacyMeta.channel).toBe('500');
    expect(legacyMeta.media).toEqual(['1.jpg', '101.jpg']);
    expect(legacyMeta.originalMessages.map((m: { id: number }) => m.id)).toEqual([
      10, 101,
    ]);

    // Exclusive directory lock refuses concurrent writer with MEDIA_DIR_LOCKED.
    const lockDir = join(root, 'locked');
    await mkdir(lockDir);
    await withExclusiveLock(
      join(lockDir, '.stitchgram.lock'),
      async () => {
        await expect(
          service.downloadMedia({
            channel: '500',
            messageIds: [101],
            dir: lockDir,
          }),
        ).rejects.toMatchObject({
          code: 'MEDIA_DIR_LOCKED',
          status: 409,
          retryable: true,
        });
      },
      { timeoutMs: 0, mode: 0o600 },
    );
  } finally {
    await fixture.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

test('downloadMedia multi-batch success and MEDIA_FILE_CONFLICT refusal agree over HTTP, remote CLI and MCP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-download-surface-'));
  const p101 = Buffer.from('photo-101-surface');
  const p201 = Buffer.from('photo-201-surface');
  const messages = new Map([
    [
      101,
      {
        message: photoMessage(101, 500, p101, 'Secret caption 101'),
        payload: p101,
      },
    ],
    [
      201,
      {
        message: photoMessage(201, 500, p201, 'Secret caption 201'),
        payload: p201,
      },
    ],
  ]);
  const fixture = createFixtureClient(500, messages);
  const service = telegramService(fixture.client, (work, signal) =>
    work(signal ?? new AbortController().signal),
  );
  const surface = telegramSurface(service, 'fixture-secret', () => ({}));
  const fetch = createHandler(surface.config);
  const remote = await createCliInvoker({
    name: 'fixture-download',
    access: {
      gate: { beforeHandle: principalPolicy('fixture-secret').authorize },
    },
    context: () => ({ principal: { kind: 'operator' } }),
    services: [
      implementRemote(
        telegramContract,
        createHttpClient({
          baseUrl: 'http://localhost',
          headers: { Authorization: 'Bearer fixture-secret' },
          retry: { limit: 0 },
          fetch: (input, init) => fetch(new Request(input, init)),
        }),
      ),
    ],
  });
  const post = (body: unknown) =>
    fetch(
      new Request('http://localhost/downloadMedia', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer fixture-secret',
        },
        body: JSON.stringify(body),
      }),
    );
  try {
    // Batch 1 via HTTP.
    const httpRes = await post({ channel: '500', messageIds: [101], dir });
    expect(httpRes.status).toBe(200);
    expect(telegramOutputs.downloadMedia.parse(await httpRes.json())).toEqual({
      ok: true,
      media: 1,
      files: ['101.jpg'],
      dir,
      text: 'Secret caption 101',
    });

    // Batch 2 via remote CLI into the SAME folder.
    const cliRes = await remote.invoke('downloadMedia', {
      channel: '500',
      messageIds: [201],
      dir,
    });
    expect(cliRes.ok).toBe(true);
    expect(telegramOutputs.downloadMedia.parse(cliRes.data)).toEqual({
      ok: true,
      media: 1,
      files: ['201.jpg'],
      dir,
      text: 'Secret caption 201',
    });
    expect((await readdir(dir)).sort()).toEqual(['101.jpg', '201.jpg', 'meta.json']);

    // Tamper with 201.jpg -> HTTP, remote CLI and MCP all refuse with 409 MEDIA_FILE_CONFLICT.
    await writeFile(join(dir, '201.jpg'), Buffer.from('conflicting-content'));
    const conflictInput = { channel: '500', messageIds: [201], dir };

    const httpConflict = await post(conflictInput);
    expect(httpConflict.status).toBe(409);
    const httpConflictText = await httpConflict.text();
    expect(httpConflictText).toContain('MEDIA_FILE_CONFLICT');
    expect(httpConflictText).toContain('201.jpg');
    expect(httpConflictText).not.toContain(dir);
    expect(httpConflictText).not.toContain('Secret caption');

    const cliConflict = await remote.invoke('downloadMedia', conflictInput);
    expect(cliConflict.ok).toBe(false);
    expect(cliConflict.error?.code).toBe('MEDIA_FILE_CONFLICT');
    expect(cliConflict.error?.retryable).toBe(false);
    expect(cliConflict.error?.message).toContain('201.jpg');

    const mcpConflict = await rpc(fetch, 'tools/call', {
      name: 'downloadMedia',
      arguments: conflictInput,
    });
    expect(mcpConflict.body?.result?.isError).toBe(true);
    const mcpText = JSON.stringify(mcpConflict.body);
    expect(mcpText).toContain('MEDIA_FILE_CONFLICT');
    expect(mcpText).toContain('201.jpg');
    expect(mcpText).not.toContain(dir);
  } finally {
    await surface.close();
    await fixture.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});

test('savePost uses message-id media names compatible with readMeta', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stitchgram-savepost-'));
  const p301 = Buffer.from('album-photo-301');
  const p302 = Buffer.from('album-photo-302');
  const m301 = photoMessage(301, 500, p301, 'Album Title\nBody');
  const m302 = photoMessage(302, 500, p302, '');
  m301.groupedId = bigInt(777);
  m302.groupedId = bigInt(777);
  const messages = new Map([
    [301, { message: m301, payload: p301 }],
    [302, { message: m302, payload: p302 }],
  ]);
  const fixture = createFixtureClient(500, messages);
  try {
    const service = contentService(fixture.client);
    const saved = await service.savePost({
      channel: '500',
      messageIds: [301, 302],
      dir,
    });
    expect(saved.ok).toBe(true);
    expect(saved.saved).toMatchObject([{ title: 'Album Title' }]);
    const postDir = join(dir, saved.saved[0]?.folder ?? 'no post');
    const meta = readMeta(postDir);
    expect(meta.media).toEqual(['301.jpg', '302.jpg']);
    expect(meta.messageIds).toEqual([301, 302]);
  } finally {
    await fixture.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});

test('MEDIA_FILE_CONFLICT preserves AppError structure directly', async () => {
  const error = new AppError('MEDIA_FILE_CONFLICT', {
    message: 'Target file already exists with different content: 1.jpg',
    status: 409,
    retryable: false,
  });
  expect(error.status).toBe(409);
  expect(error.retryable).toBe(false);
});
