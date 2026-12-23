import { telegramInputs, testAction } from '@stitchgram/shared';
import { bareName } from './peers';

const ID = /^-?\d{1,20}$/;
const USERNAME = /^@?[a-z]\w{3,31}$/i;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const PUBLIC_LINK = /^(?:https?:\/\/)?(?:www\.)?t\.me\//i;
const METHOD = /^[a-z]{2,20}\.[a-z]\w{1,58}$/i;
const actions: ReadonlySet<string> = new Set([
  ...telegramInputs.setMember.shape.action.options,
  ...testAction.options.map(({ shape }) => shape.operation.value),
]);

/** Stands for anything that is not the ID or the public name of a chat: an invite link, a phone number or a text. */
export const OTHER = '(other)';

/** The part of a supplied peer that the journal keeps. A public link becomes the username in it. */
export function journalTarget(supplied: string | null | undefined): string | null {
  if (supplied === null || supplied === undefined) return null;
  const peer = supplied.trim();
  if (
    peer === 'me' ||
    peer === OTHER ||
    [ID, UUID, USERNAME].some((form) => form.test(peer))
  )
    return peer;
  const name = bareName(peer);
  return PUBLIC_LINK.test(peer) &&
    USERNAME.test(name) &&
    name.toLowerCase() !== 'joinchat'
    ? `@${name}`
    : OTHER;
}

/** A Telegram method, or a known action of `setMember` or of a bot test. */
export const journalAction = (supplied: string | null | undefined): string | null =>
  supplied && (actions.has(supplied) || METHOD.test(supplied)) ? supplied : null;
