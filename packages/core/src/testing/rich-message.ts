import { createHash } from 'node:crypto';
import type { TestRichBlock, TestRichMedia } from '@stitchgram/shared';
import { Api } from 'teleproto';
import { richText as plainRichText } from '../telegram/buttons';

const richText = (text: Api.TypeRichText) => plainRichText(text, { formulas: true });

const headingLevels = {
  PageBlockTitle: 1,
  PageBlockSubtitle: 2,
  PageBlockHeader: 2,
  PageBlockSubheader: 3,
  PageBlockHeading1: 1,
  PageBlockHeading2: 2,
  PageBlockHeading3: 3,
  PageBlockHeading4: 4,
  PageBlockHeading5: 5,
  PageBlockHeading6: 6,
} as const;

function captionFields(caption: Api.TypePageCaption) {
  const text = richText(caption.text);
  const credit = richText(caption.credit);
  return { caption: text || undefined, credit: credit || undefined };
}

function dimensions(size: { w: number; h: number } | undefined) {
  return size && size.w > 0 && size.h > 0 ? { width: size.w, height: size.h } : {};
}

function largestPhotoSize(photo: Api.TypePhoto | undefined) {
  if (!(photo instanceof Api.Photo)) return undefined;
  let largest: { w: number; h: number } | undefined;
  for (const size of photo.sizes) {
    if (!('w' in size) || size.w <= 0 || size.h <= 0) continue;
    if (!largest || size.w * size.h > largest.w * largest.h) largest = size;
  }
  return largest;
}

function documentMedia(
  kind: 'video' | 'audio' | 'document',
  document: Api.TypeDocument | undefined,
): TestRichMedia {
  const attributes = document instanceof Api.Document ? document.attributes : [];
  const sizes = attributes
    .filter(
      (item) =>
        item instanceof Api.DocumentAttributeVideo ||
        item instanceof Api.DocumentAttributeImageSize,
    )
    .filter(({ w, h }) => w > 0 && h > 0);
  const size =
    sizes.find((item) => item instanceof Api.DocumentAttributeVideo) ?? sizes[0];
  const voice = attributes.some(
    (item) => item instanceof Api.DocumentAttributeAudio && item.voice,
  );
  const animated = attributes.some(
    (item) => item instanceof Api.DocumentAttributeAnimated,
  );
  return {
    kind:
      kind === 'video' && animated
        ? 'animation'
        : kind === 'audio' && voice
          ? 'voice'
          : kind,
    ...dimensions(size),
  };
}

export function richMessageContent(message: Api.Message) {
  const rich = message.richMessage;
  if (!rich) return undefined;
  const photos = new Map(rich.photos.map((photo) => [String(photo.id), photo]));
  const documents = new Map(
    rich.documents.map((document) => [String(document.id), document]),
  );
  const attachments = new Map<string, Api.Photo | Api.Document>();
  const peer =
    message.peerId instanceof Api.PeerUser ? String(message.peerId.userId) : undefined;

  function blocks(input: Api.TypePageBlock[]): TestRichBlock[] {
    return input.flatMap((item) => {
      const projected = block(item);
      return projected ? [projected] : [];
    });
  }

  function listItem(
    item: Api.TypePageListItem | Api.TypePageListOrderedItem,
  ): TestRichBlock {
    return 'text' in item
      ? { kind: 'list-item', text: richText(item.text) }
      : { kind: 'list-item', blocks: blocks(item.blocks) };
  }

  function media(
    view: TestRichMedia,
    caption: Api.TypePageCaption,
    file: Api.TypePhoto | Api.TypeDocument | undefined,
  ): TestRichBlock {
    if (!peer || (!(file instanceof Api.Photo) && !(file instanceof Api.Document)))
      return { kind: 'media', media: view, ...captionFields(caption) };
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([peer, message.id, file.className, String(file.id)]))
      .digest('hex');
    attachments.set(fingerprint, file);
    return { kind: 'media', media: { ...view, fingerprint }, ...captionFields(caption) };
  }

  function documentBlock(
    kind: 'video' | 'audio' | 'document',
    id: string,
    caption: Api.TypePageCaption,
  ) {
    const document = documents.get(id);
    return media(documentMedia(kind, document), caption, document);
  }

  function block(item: Api.TypePageBlock): TestRichBlock | undefined {
    switch (item.className) {
      case 'PageBlockTitle':
      case 'PageBlockSubtitle':
      case 'PageBlockHeader':
      case 'PageBlockSubheader':
      case 'PageBlockHeading1':
      case 'PageBlockHeading2':
      case 'PageBlockHeading3':
      case 'PageBlockHeading4':
      case 'PageBlockHeading5':
      case 'PageBlockHeading6':
        return {
          kind: 'heading',
          level: headingLevels[item.className],
          text: richText(item.text),
        };
      case 'PageBlockParagraph':
      case 'PageBlockKicker':
        return { kind: 'paragraph', text: richText(item.text) };
      case 'PageBlockPreformatted':
        return { kind: 'preformatted', text: richText(item.text) };
      case 'PageBlockFooter':
        return { kind: 'footer', text: richText(item.text) };
      case 'PageBlockDivider':
        return { kind: 'divider' };
      case 'PageBlockMath':
        return { kind: 'math', text: item.source };
      case 'PageBlockThinking':
        return { kind: 'thinking', text: richText(item.text) };
      case 'PageBlockBlockquote':
      case 'PageBlockPullquote':
        return {
          kind: 'quote',
          text: richText(item.text),
          caption: richText(item.caption) || undefined,
        };
      case 'PageBlockBlockquoteBlocks':
        return {
          kind: 'quote',
          blocks: blocks(item.blocks),
          caption: richText(item.caption) || undefined,
        };
      case 'PageBlockDetails':
        return {
          kind: 'details',
          text: richText(item.title),
          open: !!item.open,
          blocks: blocks(item.blocks),
        };
      case 'PageBlockList':
        return { kind: 'list', blocks: item.items.map(listItem) };
      case 'PageBlockOrderedList':
        return { kind: 'ordered-list', blocks: item.items.map(listItem) };
      case 'PageBlockTable':
        return {
          kind: 'table',
          text: richText(item.title),
          blocks: item.rows.map((row) => ({
            kind: 'table-row',
            blocks: row.cells.map((cell) => ({
              kind: 'table-cell',
              text: cell.text ? richText(cell.text) : undefined,
            })),
          })),
        };
      case 'PageBlockPhoto': {
        const photo = photos.get(String(item.photoId));
        return media(
          { kind: 'photo', ...dimensions(largestPhotoSize(photo)) },
          item.caption,
          photo,
        );
      }
      case 'PageBlockVideo':
        return documentBlock('video', String(item.videoId), item.caption);
      case 'PageBlockAudio':
        return documentBlock('audio', String(item.audioId), item.caption);
      case 'PageBlockDocument':
        return documentBlock('document', String(item.documentId), item.caption);
      case 'PageBlockCover':
        return { kind: 'cover', blocks: blocks([item.cover]) };
      case 'PageBlockCollage':
      case 'PageBlockSlideshow':
        return {
          kind: item.className === 'PageBlockCollage' ? 'collage' : 'slideshow',
          blocks: blocks(item.items),
          ...captionFields(item.caption),
        };
      case 'PageBlockEmbedPost':
        return {
          kind: 'embed',
          blocks: blocks(item.blocks),
          ...captionFields(item.caption),
        };
      case 'PageBlockEmbed':
        return { kind: 'embed', ...captionFields(item.caption) };
    }
  }

  return { blocks: blocks(rich.blocks), attachments };
}

export function richBlockText(blocks: TestRichBlock[]): string {
  return blocks
    .flatMap((block) => [
      block.text,
      block.blocks && richBlockText(block.blocks),
      block.caption,
      block.credit,
    ])
    .filter(Boolean)
    .join('\n');
}
