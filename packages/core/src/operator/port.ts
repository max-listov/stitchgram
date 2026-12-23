import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { writeFileAtomicSync } from 'stitchkit/files';
import { environment } from '../env';
import { localProfileFile, moveLocalProfile } from '../server/operator-key';
import { type Installation, portOf, startService, whileStopped } from './setup';

export interface PortChange {
  port: number;
  previousPort: number;
  /** Profiles here that still name the previous port. */
  otherProfiles: string[];
}

/** The same file with another port. Every other line stays as the person wrote it. */
export function withPort(settings: string, port: number): string {
  const line = /^[ \t]*(?:export[ \t]+)?API_PORT[ \t]*=.*$/gm;
  if (line.test(settings)) return settings.replace(line, `API_PORT=${port}`);
  return `${settings}${settings === '' || settings.endsWith('\n') ? '' : '\n'}API_PORT=${port}\n`;
}

function requireUnused(port: number) {
  try {
    void Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response() }).stop(
      true,
    );
  } catch (error) {
    throw new AppError('PORT_IN_USE', {
      message: `The port ${port} cannot be used. Another program may hold it.`,
      status: 409,
      cause: error,
    });
  }
}

/** What a file has now, and how to bring it back. */
function keep(file: string): () => void {
  if (!existsSync(file)) return () => {};
  const [text, mode] = [readFileSync(file, 'utf8'), statSync(file).mode & 0o777];
  return () => {
    writeFileAtomicSync(file, text, { mode });
  };
}

/** Moves the service of this computer to another port. If it does not start there, the previous port comes back. */
export async function changePort(
  installation: Installation,
  port: number,
  configured = environment.API_PORT,
  home?: string,
): Promise<PortChange> {
  const { root } = installation;
  const file = join(root, '.env');
  if (configured)
    throw new AppError('PORT_IS_CONFIGURED', {
      message: 'API_PORT is set in the environment.',
      status: 409,
      hint: 'Change the value there, then restart the service.',
    });
  if (!existsSync(file))
    throw new AppError('NOT_SET_UP', {
      message: 'There is no service here yet.',
      status: 404,
      hint: 'Connect Telegram first.',
    });
  const previousPort = portOf(root);
  if (port === previousPort) return { port, previousPort, otherProfiles: [] };
  requireUnused(port);

  const files = [keep(file), keep(localProfileFile(home))];
  const restore = () => {
    for (const bringBack of files) bringBack();
  };
  let otherProfiles: string[] = [];
  const installed = await whileStopped(installation, async () => {
    try {
      otherProfiles = moveLocalProfile(previousPort, port, home).otherProfiles;
      writeFileAtomicSync(file, withPort(readFileSync(file, 'utf8'), port), {
        mode: statSync(file).mode & 0o777,
      });
    } catch (error) {
      restore();
      throw error;
    }
  });
  if (installed) {
    try {
      await startService(installation);
    } catch (error) {
      await whileStopped(installation, async () => restore());
      await startService(installation);
      throw new AppError('PORT_NOT_CHANGED', {
        message: `The service did not start on the port ${port}. It uses ${previousPort} again.`,
        status: 409,
        cause: error,
      });
    }
  }
  return { port, previousPort, otherProfiles };
}
