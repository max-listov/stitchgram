import { AppError } from 'stitchkit/contract';

/** Refuses a port that another program holds. */
export function requireUnused(port: number, hostname = '127.0.0.1') {
  try {
    void Bun.serve({ hostname, port, fetch: () => new Response() }).stop(true);
  } catch (error) {
    throw new AppError('PORT_IN_USE', {
      message: `The port ${port} cannot be used. Another program may hold it.`,
      status: 409,
      cause: error,
    });
  }
}
