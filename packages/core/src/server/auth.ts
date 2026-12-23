import { secretsEqual } from 'stitchkit/server';
import { notUsable } from '../core/errors';

/** An empty key would match an empty header, so it admits nobody. */
export function assertAuthorized(request: Request, token: string): void {
  const authorization = request.headers.get('authorization');
  const apiToken = request.headers.get('x-api-token');
  const known =
    token !== '' &&
    ((authorization !== null && secretsEqual(authorization, `Bearer ${token}`)) ||
      (apiToken !== null && secretsEqual(apiToken, token)));
  if (!known) throw notUsable('UNAUTHORIZED');
}
