import { expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Api } from 'teleproto';
import { FloodWaitError } from 'teleproto/errors';
import {
  createFixtureClient,
  documentMessage,
  outputFilePath,
} from '../testing/download-client';
import { contentService } from './content';

test('downloadMedia loads four files at a time, keeps their order and saves none when one fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stitchgram-download-parallel-'));
  const ids = Array.from({ length: 10 }, (_, index) => 101 + index);
  const messages = new Map(
    ids.map((id) => {
      const payload = Buffer.from(`file-${id}`);
      return [
        id,
        {
          message: documentMessage(id, 500, payload, 'a.pdf', 'application/pdf'),
          payload,
        },
      ];
    }),
  );
  const fixture = createFixtureClient(500, messages);
  try {
    let open = 0;
    let most = 0;
    let asked = 0;
    const refused = new Set<number>();
    fixture.spies.downloadMedia.mockImplementation(async (message, params) => {
      const id = message instanceof Api.Message ? message.id : 0;
      const dest = outputFilePath(params);
      const payload = messages.get(id)?.payload;
      if (!payload || !dest) return undefined;
      most = Math.max(most, ++open);
      try {
        // The first files take the longest, so they finish last.
        await Bun.sleep(3 * (111 - id));
        if (refused.has(id)) return undefined;
        if (id === 102 && ++asked === 1)
          throw new FloodWaitError({ request: new Api.help.GetConfig(), capture: 0 });
        await writeFile(dest, payload);
        return dest;
      } finally {
        open--;
      }
    });
    const service = contentService(fixture.client);
    const files = ids.map((id) => `${id}.pdf`);
    const dir = join(root, 'all');
    const result = await service.downloadMedia({ channel: '500', messageIds: ids, dir });
    expect(result.files).toEqual(files);
    expect(most).toBe(4);
    // Telegram asked for a pause once, and the file is not lost.
    expect(asked).toBe(2);
    for (const id of ids)
      expect(await readFile(join(dir, `${id}.pdf`), 'utf8')).toBe(`file-${id}`);

    refused.add(105);
    const none = join(root, 'none');
    await expect(
      service.downloadMedia({ channel: '500', messageIds: ids, dir: none }),
    ).rejects.toThrow('MEDIA_UNAVAILABLE: 105');
    expect(open).toBe(0);
    expect(await readdir(none)).toEqual([]);
  } finally {
    await fixture.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});
