import {
  type TelegramBroadcastFailure,
  TelegramBroadcastFailureSchema,
} from 'stitchkit/telegram';
import { FloodWaitError, RPCError } from 'teleproto/errors';

/** Telegram's own names for refusals that the caller can act on. Any other name stays in the service log. */
const explained = new Set(
  `
	CHANNEL_PRIVATE CHANNELS_TOO_MUCH CHAT_ADMIN_REQUIRED CHAT_FORWARDS_RESTRICTED CHAT_NOT_MODIFIED CHAT_RESTRICTED
	CHAT_SEND_MEDIA_FORBIDDEN CHAT_WRITE_FORBIDDEN INVITE_HASH_EXPIRED INVITE_HASH_INVALID MEDIA_CAPTION_TOO_LONG
	MESSAGE_AUTHOR_REQUIRED MESSAGE_EDIT_TIME_EXPIRED MESSAGE_ID_INVALID MESSAGE_NOT_MODIFIED MESSAGE_TOO_LONG
	MSG_ID_INVALID PARTICIPANT_ID_INVALID PEER_ID_INVALID PREMIUM_ACCOUNT_REQUIRED PRIVACY_PREMIUM_REQUIRED
	REACTION_INVALID RIGHT_FORBIDDEN SCHEDULE_DATE_TOO_LATE SCHEDULE_TOO_MUCH TOPIC_CLOSED TOPIC_DELETED
	USER_ADMIN_INVALID USER_ALREADY_PARTICIPANT USER_BANNED_IN_CHANNEL USER_NOT_MUTUAL_CONTACT USER_NOT_PARTICIPANT
	USER_PRIVACY_RESTRICTED USERNAME_INVALID USERNAME_NOT_OCCUPIED USERNAME_OCCUPIED YOU_BLOCKED_USER
`
    .trim()
    .split(/\s+/),
);

/** Telegram's names for a session that no longer works. Only a new sign-in helps. */
export const sessionEnded: ReadonlySet<string> = new Set([
  'AUTH_KEY_UNREGISTERED',
  'AUTH_KEY_INVALID',
  'AUTH_KEY_DUPLICATED',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'USER_DEACTIVATED',
  'USER_DEACTIVATED_BAN',
]);

export const endsSession = (error: unknown) =>
  error instanceof RPCError &&
  (error.code === 401 || sessionEnded.has(error.errorMessage));

export function refusalReason(error: unknown): string | undefined {
  return error instanceof RPCError && explained.has(error.errorMessage)
    ? error.errorMessage
    : undefined;
}

/** Only explicit MTProto refusals certify that an external write did not happen. */
export function classifyMtprotoFailure(error: unknown): TelegramBroadcastFailure {
  if (error instanceof FloodWaitError) {
    const wait = TelegramBroadcastFailureSchema.safeParse({
      kind: 'retry-after',
      retryAfterMs: error.seconds * 1000,
    });
    if (wait.success) return wait.data;
  }
  if (error instanceof RPCError && error.errorMessage === 'BOT_RESPONSE_TIMEOUT') {
    // The bot may have applied the callback before its answer timed out.
    return { kind: 'ambiguous' };
  }
  if (error instanceof RPCError && [400, 401, 403, 404].includes(error.code ?? 0)) {
    return { kind: 'permanent' };
  }
  return { kind: 'ambiguous' };
}
