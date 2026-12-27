import { AppError } from 'stitchkit/contract';

/** Refuses a call with a stable code. Its text is fixed and repeats nothing from the call, so the caller gets both. */
export class HttpError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

/** Each code always has the same text. */
const messages = {
  UNAUTHORIZED: ['Unauthorized', 401],
  PEER_INVALID: ['Name the chat with its numeric ID or username.', 400],
  PEER_NOT_FOUND: [
    'This account cannot find the chat. Check the ID or username. A numeric ID works only for a chat that the account has already seen.',
    404,
  ],
  RECIPIENT_NOT_ALLOWED: [
    'This person is not in the list of people who can get messages.',
    403,
  ],
  RECIPIENTS_UNAVAILABLE: [
    'The list of people who can get messages is not available.',
    500,
  ],
  MESSAGE_NOT_FOUND: ['There is no such message in this chat.', 404],
  TOO_MANY_MESSAGES: ['Too many messages for one call.', 400],
  BUTTON_SELECTOR_INVALID: [
    'Choose one button: by its text, by its row and column, or by its index.',
    400,
  ],
  BUTTON_AMBIGUOUS: ['Several buttons have this text. Choose one by its index.', 409],
  BUTTON_NOT_FOUND: ['The message has no such button.', 404],
  BUTTON_CHANGED: ['The button changed since you read it. Read the buttons again.', 409],
  BUTTON_NOT_SUPPORTED: ['This type of button cannot be pressed from here.', 400],
  PATH_NOT_ABSOLUTE: ['The path must be absolute.', 400],
  PATH_NOT_ALLOWED: [
    'Choose a folder outside the one with the service configuration.',
    400,
  ],
  FILE_NOT_FOUND: ['The file does not exist on the computer that runs the service.', 404],
  FILE_EXISTS: ['A file with this name already exists. Choose another name.', 409],
  TRANSCRIBE_NOT_FOUND: [
    'The computer that runs the service has no transcribe command.',
    409,
  ],
  METADATA_NOT_FOUND: ['The folder has no meta.json.', 404],
  METADATA_MEDIA_INVALID: ['meta.json can name only files inside its own folder.', 400],
  METADATA_MEDIA_NOT_FOUND: ['meta.json names a file that does not exist.', 404],
  CAPTION_TOO_LONG: ['The text is too long for a caption.', 400],
  CHANNEL_MISSING: ['Name the channel in the call or in meta.json.', 400],
  MESSAGE_ID_MISSING: ['Name the message in the call or in meta.json.', 400],
  ARCHIVE_NOT_FOUND: ['Archive not found in this folder.', 404],
  MEDIA_INCOMPLETE: [
    'A downloaded file does not have the expected size. Nothing was saved.',
    500,
  ],
  INVALID_PROVIDER_RESULT: ['Telegram returned an invalid result.', 500],
} as const;
export function notUsable(code: keyof typeof messages, cause?: unknown): HttpError {
  const [message, status] = messages[code];
  return new HttpError(code, message, status, cause);
}

/** A refusal whose fixed text is safe to return: it names no path, person or message. */
export const refusal = (message: string, status = 400) =>
  new AppError('REQUEST_REFUSED', { message, status, retryable: false });
