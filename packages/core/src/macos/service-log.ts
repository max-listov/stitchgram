import {
  closeSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readSync,
  type Stats,
  statSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** launchd opens this file for the output of the service and never makes it shorter. */
export const serviceLogPath = (home = homedir()) =>
  join(home, 'Library', 'Logs', 'stitchgram-service.log');

/** The first line. A log without it is from a version that wrote chat names and error texts, so it is emptied once. */
const HEADER = '# StitchGram service log, format 2\n';
const LIMIT = 5 * 1024 * 1024;
const KEPT = 1024 * 1024;

const same = (one: Stats, other: Stats | undefined) =>
  one.dev === other?.dev && one.ino === other.ino;

/**
 * Keeps the service's own log private and short. Any other output, for example a terminal or a file that a person
 * chose, stays as it is. launchd opens the log for appending, so the file can become shorter while it is written.
 */
export function tidyServiceLog({
  path = serviceLogPath(),
  output = 1,
  limit = LIMIT,
  kept = KEPT,
} = {}): 'tidied' | 'not ours' {
  const info = fstatSync(output);
  if (!info.isFile() || !same(info, statSync(path, { throwIfNoEntry: false })))
    return 'not ours';
  fchmodSync(output, 0o600);
  const reader = openSync(path, 'r');
  try {
    if (!same(info, fstatSync(reader))) return 'not ours';
    if (read(reader, 0, HEADER.length).toString() !== HEADER) replaceWith(output, '');
    else if (info.size > limit) {
      const tail = read(reader, info.size - kept, kept);
      replaceWith(output, tail.subarray(tail.indexOf('\n') + 1));
    }
  } finally {
    closeSync(reader);
  }
  return 'tidied';
}

function read(file: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, readSync(file, buffer, 0, length, position));
}

function replaceWith(output: number, text: string | Buffer) {
  ftruncateSync(output, 0);
  writeSync(output, Buffer.concat([Buffer.from(HEADER), Buffer.from(text)]));
}
