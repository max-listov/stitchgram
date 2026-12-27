import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { type MovedProgramFolders, moveProgramFolders } from 'stitchkit/program';
import { foldersOf } from '../core/paths';
import { serviceLogPath } from '../macos/service-log';

export interface MigrateRuntimeFoldersOptions {
  home?: string;
  /** How long pre-move backups of moved files are kept in the state folder. Default: 30 days. */
  keepDays?: number;
  /** Whether to remove the stale `run/` folder from data. Set true after the updated service owns the new socket. */
  cleanLegacyRun?: boolean;
}

export interface MigrateRuntimeFoldersResult {
  readonly moved: MovedProgramFolders['moved'];
  readonly removed: MovedProgramFolders['removed'];
  /** Stale ephemeral runtime folders removed from the data folder. */
  readonly cleaned: readonly string[];
}

/** The pre-table macOS log path that earlier StitchGram builds wrote to. */
export function legacyServiceLogPath(home = homedir()): string {
  // program-folder: one-time migration source from the earlier macOS log location into state
  return join(home, 'Library', 'Logs', 'stitchgram-service.log');
}

/**
 * Moves the macOS service log from `~/Library/Logs/stitchgram-service.log` into the state folder
 * (`~/.local/state/stitchgram/service.log`) using `moveProgramFolders` (byte-compared copy with a
 * kept pre-move backup), then cleans up the stale ephemeral `run/` socket directory from the data
 * folder (`~/.local/share/stitchgram/run`).
 */
export async function migrateRuntimeFolders(
  options: MigrateRuntimeFoldersOptions = {},
): Promise<MigrateRuntimeFoldersResult> {
  const folders = foldersOf(options.home);
  const home = options.home ?? homedir();
  const outcome = await moveProgramFolders({
    folders,
    moves: [{ from: legacyServiceLogPath(home), to: serviceLogPath(options.home) }],
    ...(options.keepDays !== undefined && { keepDays: options.keepDays }),
  });

  const cleaned: string[] = [];
  if (options.cleanLegacyRun !== false) {
    const legacyRun = join(folders.data, 'run');
    if (lstatSync(legacyRun, { throwIfNoEntry: false })) {
      rmSync(legacyRun, { recursive: true, force: true });
      cleaned.push(legacyRun);
    }
  }
  return { ...outcome, cleaned };
}

function copyTreeVerified(source: string, target: string): void {
  const stat = lstatSync(source);
  if (stat.isDirectory()) {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    chmodSync(target, 0o700);
    for (const entry of readdirSync(source)) {
      copyTreeVerified(join(source, entry), join(target, entry));
    }
    return;
  }
  if (!stat.isFile()) return;
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  copyFileSync(source, target);
  if (!readFileSync(source).equals(readFileSync(target))) {
    throw new Error(`Verification failed while restoring ${target}`);
  }
}

/**
 * Restores moved files back to their pre-migration paths from the kept backups returned by
 * `migrateRuntimeFolders`, verifying every restored file byte-for-byte.
 */
export function rollbackRuntimeFolders(
  moved: MovedProgramFolders['moved'],
): readonly string[] {
  const restored: string[] = [];
  for (const entry of moved) {
    if (!existsSync(entry.kept)) {
      throw new Error(`Cannot roll back ${entry.from}: backup ${entry.kept} is missing`);
    }
    copyTreeVerified(entry.kept, entry.from);
    restored.push(entry.from);
  }
  return restored;
}
