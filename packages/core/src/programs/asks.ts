import type { Approval } from '@stitchgram/shared';
import type { AgentAsk } from './contract';

const TITLES: Record<string, string> = {
  react: 'Change reaction',
  callApi: 'Call Telegram API',
  deleteScheduled: 'Cancel scheduled messages',
};
const LABELS: Record<string, string> = { parseMode: 'Format' };
/** What people in the chat will read. */
const TEXTS = new Set(['message', 'text', 'question']);

const words = (name: string) => {
  const text = name.replaceAll(/(?<=[a-z])(?=[A-Z])/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
function titleOf({ operation, fields }: Approval) {
  const value = (name: string) => fields.find((field) => field.name === name)?.value;
  if (operation === 'pinMessage' && value('pinned') === 'false') return 'Unpin message';
  return TITLES[operation] ?? words(operation);
}

/** Everything that the call does, so the owner allows nothing unseen. The purpose stands in the request. */
function detailsOf({ fields, messages }: Approval): AgentAsk['details'] {
  const seen = new Set(messages.map(({ id }) => String(id)));
  /** The preview of a message says more than its number. */
  const isPreviewed = (name: string, value: string) =>
    name.startsWith('messageId') &&
    (value.match(/\d+/g) ?? ['']).every((id) => seen.has(id));
  const told = fields.filter(
    ({ name, value }) => name !== 'purpose' && !isPreviewed(name, value),
  );
  return [
    ...told
      .filter(({ name }) => TEXTS.has(name))
      .map(({ value }) => ({ label: 'Message', value })),
    ...messages.map(({ id, text }) => ({
      label: `Message ${id}`,
      value: text || 'Without text',
    })),
    ...told
      .filter(({ name }) => !TEXTS.has(name))
      .map(({ name, value }) => ({
        label: LABELS[name] ?? words(name),
        value: { true: 'Yes', false: 'No' }[value] ?? value,
      })),
  ];
}

/**
 * What macOS shows the owner after the name of the app. The text is in it, because any program of this user can bring
 * the question.
 */
export function reasonOf(request: Approval): string {
  const text = request.fields.find(({ name }) => TEXTS.has(name))?.value;
  const told = beginning(text ?? request.messages[0]?.text ?? '', 120);
  const place = `allow “${titleOf(request)}” in ${beginning(request.chat.title, 60)}`;
  return told ? `${place}: ${told}` : place;
}
function beginning(text: string, length: number): string {
  const letters = [...text.replaceAll(/\s+/g, ' ').trim()];
  return letters.length > length
    ? `${letters.slice(0, length).join('')}…`
    : letters.join('');
}

export function askOf(
  one: Approval,
  account: string,
  state: Pick<AgentAsk, 'decidable' | 'deciding'>,
): AgentAsk {
  const purpose = one.fields.find(({ name }) => name === 'purpose')?.value;
  const title = titleOf(one);
  return {
    id: one.id,
    request: purpose ? `${title}: ${purpose}` : title,
    site: one.chat.title,
    profileId: account,
    details: detailsOf(one),
    ...state,
    expiresAt: one.expiresAt,
  };
}
