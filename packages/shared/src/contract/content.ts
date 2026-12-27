import { contentInputs, contentOutputs } from '../schemas/content';
import { change, effect, local, read } from './endpoint';

const MINUTE = 60_000;

export const contentEndpoints = {
  eventsStatus: read(
    'eventsStatus',
    'Inspect configured durable intake and bounded receipts; credentials are excluded.',
    contentInputs.eventsStatus,
    contentOutputs.eventsStatus,
  ),
  eventsFlush: effect(
    'eventsFlush',
    'Attempt due events through the explicitly configured idempotent consumer sink.',
    contentInputs.eventsFlush,
    contentOutputs.eventsFlush,
  ),
  sendFolder: effect(
    'sendFolder',
    'Publish a consumer folder using its metadata.',
    contentInputs.sendFolder,
    contentOutputs.sendFolder,
  ),
  editFolder: change(
    'editFolder',
    'Update published text from a consumer folder.',
    contentInputs.editFolder,
    contentOutputs.editFolder,
  ),
  saveHistory: {
    ...local(
      'saveHistory',
      'Save every message of one chat for a period to a new JSON file, oldest first, in one call. The answer says how many there are, the first and the last one, and whether the period is complete.',
      contentInputs.saveHistory,
      contentOutputs.saveHistory,
    ),
    timeout: 10 * MINUTE,
  },
  downloadMedia: {
    ...local(
      'downloadMedia',
      'Save originals named <messageId>.<ext> from explicit message IDs outside the infrastructure without overwriting conflicting files.',
      contentInputs.downloadMedia,
      contentOutputs.downloadMedia,
    ),
    timeout: 10 * MINUTE,
  },
  transcribeMessages: {
    ...local(
      'transcribeMessages',
      'Turn voice, audio and video messages into text with the transcribe command of the computer that runs the service. A message that fails is named with its reason, and the others still have their text.',
      contentInputs.transcribeMessages,
      contentOutputs.transcribeMessages,
    ),
    timeout: 60 * MINUTE,
  },
  savePost: local(
    'savePost',
    'Save selected posts and original media to a consumer folder.',
    contentInputs.savePost,
    contentOutputs.savePost,
  ),
  syncMeta: local(
    'syncMeta',
    'Match consumer metadata against accessible channel posts.',
    contentInputs.syncMeta,
    contentOutputs.syncMeta,
  ),
  scrapeChannel: local(
    'scrapeChannel',
    'Export accessible posts to external consumer folders.',
    contentInputs.scrapeChannel,
    contentOutputs.scrapeChannel,
  ),
  archiveChannel: local(
    'archiveChannel',
    'Resume a lossless external archive; limit=0 walks all accessible history.',
    contentInputs.archiveChannel,
    contentOutputs.archiveChannel,
  ),
  refreshArchive: local(
    'refreshArchive',
    'Compare an archive with its channel: keep earlier versions of edited messages, mark deleted ones and add new ones.',
    contentInputs.refreshArchive,
    contentOutputs.refreshArchive,
  ),
  verifyArchive: read(
    'verifyArchive',
    'Verify checkpoint completeness and SHA-256 of original media.',
    contentInputs.verifyArchive,
    contentOutputs.verifyArchive,
  ),
  archiveComments: local(
    'archiveComments',
    'Archive available discussion threads for saved messages.',
    contentInputs.archiveComments,
    contentOutputs.archiveComments,
  ),
  transcribeArchive: local(
    'transcribeArchive',
    'Run local speech transcription for saved audio; videoIds explicitly opts videos in.',
    contentInputs.transcribeArchive,
    contentOutputs.transcribeArchive,
  ),
};
