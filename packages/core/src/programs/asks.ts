import type { Approval, ApprovalRecipient } from '@stitchgram/shared';
import type { AgentAsk } from './contract';

const TITLES: Record<string, string> = {
  react: 'Change reaction',
  callApi: 'Call Telegram API',
  deleteScheduled: 'Cancel scheduled messages',
  sendMessages: 'Send messages',
};
const LABELS: Record<string, string> = { parseMode: 'Format' };
/** What people in the chat will read. */
const TEXTS = new Set(['message', 'text', 'question']);

const words = (name: string) => {
  const text = name.replaceAll(/(?<=[a-z])(?=[A-Z])/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
function formatRecipient({ chat, outsideAllowlist }: ApprovalRecipient): string {
  const handle = chat.username ? ` (@${chat.username})` : '';
  const tag = outsideAllowlist ? ' [new]' : '';
  return `${chat.title}${handle}${tag}`;
}
function sameBatchText(items: readonly ApprovalRecipient[]): string | null {
  if (items.length <= 1) return null;
  const first = items[0]?.message;
  if (first === undefined) return null;
  return items.every((item) => item.message === first) ? first : null;
}
function recipientSummary(items: readonly ApprovalRecipient[]): string {
  const names = items.slice(0, 2).map((item) => item.chat.title);
  const more = items.length - names.length;
  return more > 0 ? `${names.join(', ')}, +${more} more` : names.join(', ');
}
function titleOf(one: Approval) {
  const { operation, fields, items } = one;
  if (operation === 'sendMessages' && items?.length) {
    return items.length === 1 ? 'Send message' : `Send ${items.length} messages`;
  }
  const value = (name: string) => fields.find((field) => field.name === name)?.value;
  if (operation === 'pinMessage' && value('pinned') === 'false') return 'Unpin message';
  return TITLES[operation] ?? words(operation);
}

/** Everything that the call does, so the owner allows nothing unseen. The purpose stands in the request. */
function detailsOf(one: Approval): AgentAsk['details'] {
  const { fields, messages, items, outsideAllowlist, caller } = one;
  const seen = new Set(messages.map(({ id }) => String(id)));
  /** The preview of a message says more than its number. */
  const isPreviewed = (name: string, value: string) =>
    name.startsWith('messageId') &&
    (value.match(/\d+/g) ?? ['']).every((id) => seen.has(id));
  const told = fields.filter(
    ({ name, value }) => name !== 'purpose' && !isPreviewed(name, value),
  );
  const batchDetails: AgentAsk['details'] = [];
  if (items?.length) {
    const shared = sameBatchText(items);
    if (shared !== null) {
      batchDetails.push({ label: 'Message', value: shared });
      batchDetails.push({
        label: `Recipients (${items.length})`,
        value: items.map(formatRecipient).join(', '),
      });
    } else {
      for (const item of items) {
        batchDetails.push({ label: formatRecipient(item), value: item.message });
      }
    }
  } else if (outsideAllowlist) {
    batchDetails.push({
      label: 'Recipient',
      value: `${one.chat.title}${one.chat.username ? ` (@${one.chat.username})` : ''} [new contact]`,
    });
  }
  const callerParts = caller
    ? [caller.agent, caller.project, caller.session].filter(Boolean)
    : [];
  return [
    ...batchDetails,
    ...told
      .filter(({ name }) => TEXTS.has(name))
      .map(({ value }) => ({ label: 'Message', value })),
    ...messages.map(({ id, text }) => ({
      label: `Message ${id}`,
      value: text || 'Without text',
    })),
    ...(callerParts.length ? [{ label: 'Caller', value: callerParts.join(' · ') }] : []),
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
  if (request.items && request.items.length > 1) {
    const shared = sameBatchText(request.items);
    const summary = beginning(recipientSummary(request.items), 60);
    if (shared !== null) {
      return `allow sending to ${request.items.length} chats (${summary}): ${beginning(shared, 120)}`;
    }
    return `allow sending ${request.items.length} messages (${summary})`;
  }
  const singleText =
    request.items?.[0]?.message ??
    request.fields.find(({ name }) => TEXTS.has(name))?.value;
  const told = beginning(singleText ?? request.messages[0]?.text ?? '', 120);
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
  const site =
    one.items && one.items.length > 1 ? recipientSummary(one.items) : one.chat.title;
  return {
    id: one.id,
    request: purpose ? `${title}: ${purpose}` : title,
    site,
    profileId: account,
    details: detailsOf(one),
    ...state,
    expiresAt: one.expiresAt,
  };
}
