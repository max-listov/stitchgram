import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { telegramInputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { environment } from '../env';
import { outputFilePath } from '../testing/download-client';
import {
  fixture,
  inChannel,
  offlineClient,
  textMessage,
} from '../testing/fixture-client';
import { speechService } from './speech';

const path = environment.PATH;
const live = new AbortController().signal;
let work = '';
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'tg-speech-'));
  mkdirSync(join(work, 'bin'));
});
afterEach(() => {
  environment.PATH = path;
  rmSync(work, { recursive: true });
});

/** The command of the person. It repeats what it heard, and it fails for a file with `broken`. */
function command() {
  const file = join(work, 'bin', 'transcribe');
  writeFileSync(
    file,
    `#!/bin/sh
echo "$1" >> '${work}/heard'
if grep -q broken "$1"; then echo "cannot read $1" >&2; exit 3; fi
out='${work}'/out-$(basename "$1") && mkdir -p "$out"
echo '{"status":"done","engine":"fixture","error":null}' > "$out/status.json"
if grep -q silence "$1"; then echo '[]' > "$out/words.json"; else echo '[{"word":"a","start":0,"end":1}]' > "$out/words.json"; fi
cp "$1" "$out/transcript.txt"
echo progress; echo "$out"
`,
  );
  chmodSync(file, 0o755);
  environment.PATH = `${join(work, 'bin')}:${path}`;
}
function media(
  id: number,
  sound: string,
  attributes: Api.TypeDocumentAttribute[],
  mimeType: string,
) {
  const document = new Api.Document({
    id: bigInt(id),
    accessHash: bigInt(1),
    fileReference: Buffer.alloc(0),
    date: 0,
    mimeType,
    size: bigInt(sound.length),
    dcId: 2,
    attributes,
  });
  return textMessage(id, inChannel, '', {
    media: new Api.MessageMediaDocument({ document }),
  });
}
const voice = (id: number, sound: string) =>
  media(
    id,
    sound,
    [new Api.DocumentAttributeAudio({ voice: true, duration: 1 })],
    'audio/ogg',
  );
const plain = (id: number, sound: string, mime: string) =>
  media(id, sound, [new Api.DocumentAttributeFilename({ fileName: 'a.bin' })], mime);

/** `sounds` is what Telegram gives for each message. Undefined means that it gives no file. */
function channel(messages: Api.Message[], sounds: Record<number, string | undefined>) {
  const offline = offlineClient((request) => {
    if (!(request instanceof Api.channels.GetMessages)) return undefined;
    const asked = request.id.map((item) =>
      item instanceof Api.InputMessageID ? item.id : Number(item),
    );
    return new Api.messages.Messages({
      messages: asked.map(
        (id) =>
          messages.find((message) => message.id === id) ?? new Api.MessageEmpty({ id }),
      ),
      topics: [],
      chats: [fixture.channel],
      users: [],
    });
  });
  spyOn(offline.client, 'downloadMedia').mockImplementation(async (message, params) => {
    const sound = message instanceof Api.Message ? sounds[message.id] : undefined;
    const file = outputFilePath(params);
    if (sound === undefined || !file) return undefined;
    writeFileSync(file, sound);
    return file;
  });
  return offline;
}
const input = (...messageIds: number[]) =>
  telegramInputs.transcribeMessages.parse({ channel: 'harbour_news', messageIds });
const leftovers = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith('stitchgram-speech-'));

test('each message gets its text or its own reason, in the order of the call', async () => {
  command();
  const before = leftovers();
  await using offline = channel(
    [
      voice(1, 'Good morning'),
      voice(2, 'broken'),
      voice(3, 'silence'),
      voice(4, 'gone'),
      voice(5, 'cut off'),
      textMessage(6, inChannel, 'only text'),
      plain(7, 'A recording', 'audio/mp4'),
      plain(8, 'A table', 'text/csv'),
      voice(9, 'Good evening'),
    ],
    {
      1: 'Good morning',
      2: 'broken',
      3: 'silence',
      5: 'cut',
      7: 'A recording',
      8: 'A table',
      9: 'Good evening',
    },
  );
  const result = await speechService(offline.client).transcribeMessages(
    input(9, 1, 2, 3, 4, 5, 6, 7, 8, 10, 1),
    live,
  );
  type Result = (typeof result.results)[number];
  type Reason = Extract<Result, { status: 'error' }>['error'];
  const done = (id: number, text: string): Result => ({
    id,
    status: 'done',
    text,
    engine: 'fixture',
  });
  const error = (id: number, reason: Reason): Result => ({
    id,
    status: 'error',
    error: reason,
  });
  expect(result).toEqual({
    ok: true,
    failed: 7,
    results: [
      done(9, 'Good evening'),
      done(1, 'Good morning'),
      error(2, 'TRANSCRIPTION_FAILED'),
      error(3, 'TRANSCRIPTION_EMPTY'),
      error(4, 'MEDIA_UNAVAILABLE'),
      error(5, 'MEDIA_UNAVAILABLE'),
      error(6, 'NO_SOUND'),
      done(7, 'A recording'),
      error(8, 'NO_SOUND'),
      error(10, 'MESSAGE_NOT_FOUND'),
    ],
  });
  // The command heard only what is a recording, and no recording stays behind.
  expect(readFileSync(join(work, 'heard'), 'utf8').trim().split('\n')).toHaveLength(5);
  expect(leftovers()).toEqual(before);
}, 20_000);

test('a computer without the command says so before anything is loaded', async () => {
  environment.PATH = join(work, 'bin');
  await using offline = channel([voice(1, 'Good morning')], { 1: 'Good morning' });
  await expect(
    speechService(offline.client).transcribeMessages(input(1), live),
  ).rejects.toMatchObject({ code: 'TRANSCRIBE_NOT_FOUND', status: 409 });
  expect(offline.requests).toEqual([]);
});

test('a stop ends the call and is not reported as a failed message', async () => {
  command();
  const before = leftovers();
  const caller = new AbortController();
  await using offline = channel([voice(1, 'Good morning')], { 1: 'Good morning' });
  spyOn(offline.client, 'downloadMedia').mockImplementation(async () => {
    caller.abort(new Error('CALLER_LEFT'));
    return undefined;
  });
  await expect(
    speechService(offline.client).transcribeMessages(input(1), caller.signal),
  ).rejects.toThrow('CALLER_LEFT');
  expect(leftovers()).toEqual(before);
});
