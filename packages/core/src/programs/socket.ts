import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from 'stitchkit/contract';
import { serveNode, unixPeerOf } from 'stitchkit/node';
import type { ServiceDef } from 'stitchkit/server';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';

const log = createLogger('stitchgram:programs');

/**
 * The socket for programs of the same user. It has no key: the rights of the file and of its folder let
 * nobody else in. It tells what was done and never opens an account operation.
 */
export async function openProgramSocket(path: string, services: ServiceDef[]) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  // One service has this folder, so a file that is still here belongs to one that has ended.
  rmSync(path, { force: true });
  const server = await serveNode({
    unix: { path, mode: 0o600 },
    services,
    hooks: {
      authorize(ctx) {
        if (!ctx.req || !unixPeerOf({ req: ctx.req }))
          throw new AppError('OWNER_REQUIRED', {
            message: 'Only a program of this user can ask.',
            status: 403,
          });
      },
      onError(_ctx, error, endpoint) {
        if (AppError.is(error)) return undefined;
        log.error('a program got no answer', {
          operation: endpoint?.key,
          cause: safeCause(error),
        });
        const answer = new AppError('INTERNAL_SERVER_ERROR', {
          message: 'Internal server error',
          status: 500,
        });
        return Response.json(answer.toJSON(), { status: answer.status });
      },
    },
  });
  return { close: () => server.shutdown() };
}
