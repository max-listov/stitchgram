import { ApiError, type ClientConfig, type ClientFetch } from 'stitchkit/http';
import { z } from 'zod';
import { accountHeader, accountName } from './accounts';
import { clientOrigin, clientOriginHeader, encodeClientOrigin } from './client-origin';
import { chatKeyToken } from './keys';
import { testToken } from './testing';

export interface StitchGramClientOptions {
  /** Service origin, without credentials, a path, query or fragment. */
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs?: number;
  /** Name of the Telegram account in the service. Without it, the main account answers. */
  readonly account?: string;
  readonly fetch?: ClientFetch;
  /** Names the calling program in the service journal. It does not affect access. */
  readonly client?: StitchGramCaller;
}

export interface StitchGramCaller {
  readonly app: string;
  readonly version?: string;
  readonly host?: string;
  readonly session?: string;
}

export interface StitchGramRequestOptions {
  readonly signal?: AbortSignal;
}

const clientCodes = {
  input: 'STITCHGRAM_INVALID_INPUT',
  configuration: 'STITCHGRAM_INVALID_CONFIGURATION',
  transport: 'STITCHGRAM_TRANSPORT_ERROR',
  http: 'STITCHGRAM_HTTP_ERROR',
  output: 'STITCHGRAM_INVALID_RESPONSE',
  timeout: 'REQUEST_TIMEOUT',
  aborted: 'REQUEST_ABORTED',
};

export interface StitchGramErrorDetails {
  /** Wait this long before a new attempt. Present when Telegram asked for a pause. */
  readonly retryAfterMs?: number;
  /** Paths of the rejected input fields, without their values. */
  readonly fields?: readonly string[];
  /** Telegram's name for a refusal, such as CHAT_ADMIN_REQUIRED. Present when the caller can act on it. */
  readonly reason?: string;
  /** The write waits for the owner. Pass this ID to key.approval and do not repeat the call. */
  readonly approvalId?: string;
}

/** No response text, tokens, request bodies or validation values in the public error. */
export class StitchGramError extends Error {
  override readonly name = 'StitchGramError';
  readonly retryable = false;
  readonly retryAfterMs?: number;
  readonly fields?: readonly string[];
  readonly reason?: string;
  readonly approvalId?: string;
  constructor(
    readonly kind: keyof typeof clientCodes,
    readonly status = 0,
    readonly code = clientCodes[kind],
    details: StitchGramErrorDetails = {},
  ) {
    super(code);
    if (details.retryAfterMs !== undefined) this.retryAfterMs = details.retryAfterMs;
    if (details.fields?.length) this.fields = details.fields;
    if (details.reason !== undefined) this.reason = details.reason;
    if (details.approvalId !== undefined) this.approvalId = details.approvalId;
  }
}

const origin = z
  .url({ protocol: /^https?$/ })
  .transform((value) => new URL(value))
  .refine(
    (url) =>
      !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
  )
  .transform((url) => url.origin);
const connection = z.object({
  baseUrl: origin,
  timeoutMs: z.int().positive().max(2_147_483_647).default(30_000),
  token: z.string().regex(/^[!-~]+$/),
  account: accountName.optional(),
  client: clientOrigin
    .pick({ app: true, version: true, host: true, session: true })
    .optional(),
});
const refusalCode = z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/);
/** The only 503 codes the service sends when it refused the work itself. */
const unavailableCode = z.enum([
  'TELEGRAM_UNAVAILABLE',
  'APPLICATION_NOT_ACCEPTING',
  'ACCOUNT_NOT_READY',
]);
const pause = z.object({ retryAfterMs: z.number().nonnegative() });
const refused = z.object({ reason: refusalCode });
const undecided = z.object({ approvalId: z.uuid() });

/** Unknown keys stay out: a caller may have typed a secret into the wrong place. */
export function rejectedFields(error: z.ZodError): string[] {
  return [
    ...new Set(error.issues.map((issue) => issue.path.map(String).join('.'))),
  ].filter(Boolean);
}

function publicCode({ status, code }: ApiError) {
  if (status === 503) return unavailableCode.safeParse(code).data;
  // StitchKit uses HTTP_ERROR when the body has no structured refusal.
  return status >= 400 && status < 500 && code !== 'HTTP_ERROR'
    ? refusalCode.safeParse(code).data
    : undefined;
}

export function failure(error: unknown, signal?: AbortSignal): StitchGramError {
  if (signal?.aborted)
    return new StitchGramError(
      signal.reason?.name === 'TimeoutError' ? 'timeout' : 'aborted',
    );
  if (ApiError.is(error)) {
    if (error.status >= 300) {
      const details =
        error.status === 429
          ? pause.safeParse(error.details).data
          : error.status === 400
            ? refused.safeParse(error.details).data
            : error.code === 'APPROVAL_REQUIRED'
              ? undecided.safeParse(error.details).data
              : undefined;
      return new StitchGramError(
        'http',
        error.status,
        publicCode(error) ?? clientCodes.http,
        details,
      );
    }
    if (error.code === 'RESPONSE_CONTRACT_MISMATCH' || error.cause instanceof SyntaxError)
      return new StitchGramError('output');
    if (error.code === 'REQUEST_TIMEOUT') return new StitchGramError('timeout');
    if (error.code === 'REQUEST_ABORTED') return new StitchGramError('aborted');
  }
  return new StitchGramError('transport');
}

/** A key of one kind in the client of another would only collect refusals. */
const credentials = {
  account: (token: string) => !/^tg[tk]_/.test(token),
  chats: (token: string) => chatKeyToken.safeParse(token).success,
  test: (token: string) => testToken.safeParse(token).success,
};

export function clientConfig(
  options: StitchGramClientOptions,
  role: keyof typeof credentials,
): ClientConfig {
  const config = connection.safeParse(options);
  if (!config.success) throw new StitchGramError('configuration');
  const { baseUrl, token, timeoutMs, client, account } = config.data;
  if (!credentials[role](token)) throw new StitchGramError('configuration');
  const send = options.fetch ?? globalThis.fetch;
  return {
    baseUrl,
    timeout: timeoutMs,
    retry: { limit: 0 },
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(account ? { [accountHeader]: account } : {}),
      ...(client
        ? { [clientOriginHeader]: encodeClientOrigin({ ...client, via: 'sdk' }) }
        : {}),
    },
    async fetch(input, init) {
      const response = await send(input, {
        ...init,
        body: init?.body ?? '{}',
        redirect: 'error',
      });
      // Keep redirects and gateway pages out of the parser. StitchKit reads a refusal once.
      const readable =
        (response.status >= 400 && response.status < 500) ||
        (response.status === 503 &&
          response.headers.get('content-type')?.startsWith('application/json'));
      if (response.ok || readable) return response;
      await response.body?.cancel();
      throw new ApiError(clientCodes.http, { status: response.status });
    },
  };
}
