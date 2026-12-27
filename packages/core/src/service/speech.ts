import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceMessage } from '@stitchgram/shared/archive';
import { mapConcurrently } from 'stitchkit/primitives';
import type { TelegramClient } from 'teleproto';
import { canTranscribe, transcribeFile } from '../archive/speech';
import { serializeMessage, telegramSource } from '../archive/telegram';
import { DOWNLOADS } from '../content/media-batch';
import { notUsable } from '../core/errors';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import { peer } from '../telegram/peer';
import type { OperationOutput, Operations } from './operations';

const log = createLogger('stitchgram:speech');
type Result = OperationOutput<'transcribeMessages'>['results'][number];
type Failure = Extract<Result, { status: 'error' }>['error'];

/** A recording can also come as a plain file. An animation is a video without sound. */
const hasSound = ({ kind, mime }: NonNullable<SourceMessage['media']>) =>
  ['voice', 'audio', 'video'].includes(kind) ||
  (kind === 'document' && /^(audio|video)\//.test(mime));

export function speechService(
  client: TelegramClient,
): Pick<Operations, 'transcribeMessages'> {
  return {
    async transcribeMessages(p, signal) {
      if (!canTranscribe()) throw notUsable('TRANSCRIBE_NOT_FOUND');
      const entity = await peer(client, p.channel);
      const ids = [...new Set(p.messageIds)];
      const found = new Map(
        (await client.getMessages(entity, { ids }))
          .filter(Boolean)
          .map((message) => [message.id, serializeMessage(message).media]),
      );
      const source = await telegramSource(client, await client.getPeerId(entity));
      const folder = await mkdtemp(join(tmpdir(), 'stitchgram-speech-'));
      const failed = (id: number, error: Failure, cause?: unknown): Result => {
        // The caller stopped, or the service stops: nothing failed in this message.
        signal.throwIfAborted();
        if (cause !== undefined)
          log.warn('message not transcribed', { error, cause: safeCause(cause) });
        return { id, status: 'error', error };
      };
      const download = async (id: number): Promise<string | Result> => {
        const media = found.get(id);
        if (media === undefined) return failed(id, 'MESSAGE_NOT_FOUND');
        if (media === null || !hasSound(media)) return failed(id, 'NO_SOUND');
        const file = join(folder, `${id}.${media.extension}`);
        try {
          await source.download(id, file);
          const { size } = await stat(file);
          if (size === 0 || (media.expectedBytes ?? String(size)) !== String(size))
            throw notUsable('MEDIA_INCOMPLETE');
          return file;
        } catch (error) {
          return failed(id, 'MEDIA_UNAVAILABLE', error);
        }
      };
      try {
        const files = await mapConcurrently(ids, {
          limit: DOWNLOADS,
          signal,
          run: async (id) => ({ id, file: await download(id) }),
        });
        const results: Result[] = [];
        // One at a time: the command uses the whole computer.
        for (const { id, file } of files) {
          if (typeof file !== 'string') {
            results.push(file);
            continue;
          }
          try {
            const { text, engine } = await transcribeFile(file, signal);
            results.push({ id, status: 'done', text: text.trim(), engine });
          } catch (error) {
            const empty =
              error instanceof Error && error.message === 'TRANSCRIPTION_EMPTY';
            results.push(
              failed(id, empty ? 'TRANSCRIPTION_EMPTY' : 'TRANSCRIPTION_FAILED', error),
            );
          }
        }
        return {
          ok: true,
          failed: results.filter(({ status }) => status === 'error').length,
          results,
        };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
