import { AppError } from 'stitchkit/contract';
import type { ServiceManager } from '../host/managed';
import type { Listed } from '../programs/stitchmux';

export interface Settling {
  manager: Pick<ServiceManager, 'status' | 'install'> | null;
  /** Whether the service answers now. The previous program still runs after its file was replaced. */
  answers(): Promise<boolean>;
  /** Null where there is no app to update. */
  app: {
    status(): Promise<{ installed: boolean; running: boolean }>;
    install(open: boolean): Promise<unknown>;
  } | null;
  /** Tells StitchMux that the program is here. */
  list(): Promise<Listed>;
  command: string;
}
/** For a person. The program works without the entry. */
export const notListed = (reason: string) => `StitchMux: ${reason}`;
const words = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();

/**
 * Brings the service and the app to the version of this program. It starts nothing that a person has stopped.
 * `said` goes to a person, the reason last. Without `ok` the installer brings the previous version back.
 */
export async function settle({
  manager,
  answers,
  app,
  list,
  command,
}: Settling): Promise<{ ok: boolean; said: string[] }> {
  const said: string[] = [];
  const known = await manager?.status().catch((error: unknown) => {
    // The service of another installation is not ours to change.
    if (AppError.is(error) && error.code === 'FOREIGN_OWNER') return null;
    throw error;
  });
  if (manager && known?.installed) {
    // A stopped service and a cut-off installation say nothing about the version before, so their failure counts.
    const worked = !known.running || known.unfinished || (await answers());
    try {
      await manager.install({ keepStopped: true });
    } catch (error) {
      if (worked) return { ok: false, said: [words(error)] };
      said.push(
        `The service was not ready before the update either. Repair it with: ${command} setup`,
      );
    }
  }
  try {
    const found = await app?.status();
    if (found?.installed) await app?.install(found.running);
  } catch (error) {
    said.push(
      `The app was not updated: ${words(error)} Try again with: ${command} app install`,
    );
  }
  const listed = await list();
  if (listed.status === 'failed') said.push(notListed(listed.reason));
  return { ok: true, said };
}
