import { testMessage } from '@stitchgram/shared';
import { Api } from 'teleproto';
import { messageButtonRows } from '../telegram/buttons';
import { richBlockText, richMessageContent } from './rich-message';

export function dto(m: Api.Message) {
  const blocks = richMessageContent(m)?.blocks;
  return testMessage.parse({
    id: m.id,
    date: m.date,
    editDate: m.editDate ?? null,
    text: m.message || (blocks ? richBlockText(blocks) : ''),
    outbound: !!m.out,
    media: !m.media
      ? null
      : m.media instanceof Api.MessageMediaPhoto
        ? 'photo'
        : m.media instanceof Api.MessageMediaDocument
          ? 'document'
          : 'other',
    ...(blocks ? { blocks } : {}),
    buttons: messageButtonRows(m)
      .flat()
      .map(({ view }) => ({
        row: view.row,
        col: view.col,
        text: view.text,
        kind: view.kind,
        fingerprint: view.fingerprint,
        ...(view.style ? { style: view.style } : {}),
        ...(view.icon ? { icon_custom_emoji_id: view.icon } : {}),
      })),
  });
}
