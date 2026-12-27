import { messageInputs, messageOutputs } from '../schemas/messages';
import { change, effect, read } from './endpoint';

export const messageEndpoints = {
  getMessages: read(
    'getMessages',
    'Read messages by explicit IDs, each with its author, topic and the message that it answers.',
    messageInputs.getMessages,
    messageOutputs.getMessages,
  ),
  iterMessages: read(
    'iterMessages',
    'Read one page of history, oldest first, each message with its author, topic and the message that it answers. Filter by sender, date, kind, topic, text or post comments. For a whole period, use saveHistory.',
    messageInputs.iterMessages,
    messageOutputs.iterMessages,
  ),
  searchGlobal: read(
    'searchGlobal',
    'Search the messages of every chat of the account.',
    messageInputs.searchGlobal,
    messageOutputs.searchGlobal,
  ),
  waitForMessage: {
    ...read(
      'waitForMessage',
      'Wait up to 60 seconds for a new incoming message in one chat. Pass afterId to avoid missing an answer that came first.',
      messageInputs.waitForMessage,
      messageOutputs.waitForMessage,
    ),
    // The answer comes late on purpose. Every client waits longer than the longest wait.
    timeout: 75_000,
  },
  getButtons: read(
    'getButtons',
    'Inspect message buttons without activating them.',
    messageInputs.getButtons,
    messageOutputs.getButtons,
  ),
  listScheduled: read(
    'listScheduled',
    'List messages that wait for their time in one chat.',
    messageInputs.listScheduled,
    messageOutputs.listScheduled,
  ),
  sendMessage: effect(
    'sendMessage',
    'Send text now or later, as a reply, a topic message or a comment. Personal recipients outside the allowlist request one-time owner approval (APPROVAL_REQUIRED).',
    messageInputs.sendMessage,
    messageOutputs.sendMessage,
  ),
  sendMessages: effect(
    'sendMessages',
    'Request one owner approval to send 1..50 messages (same or different text) to any recipients on this account. Wait for the decision with approval_key.',
    messageInputs.sendMessages,
    messageOutputs.sendMessages,
  ),
  editMessage: change(
    'editMessage',
    'Edit an existing message.',
    messageInputs.editMessage,
    messageOutputs.editMessage,
  ),
  deleteMessages: change(
    'deleteMessages',
    'Delete at most 50 messages of one chat; requires confirm=true. Nothing is deleted if one ID belongs elsewhere.',
    messageInputs.deleteMessages,
    messageOutputs.deleteMessages,
  ),
  deleteScheduled: change(
    'deleteScheduled',
    'Cancel scheduled messages by IDs from listScheduled; requires confirm=true.',
    messageInputs.deleteScheduled,
    messageOutputs.deleteScheduled,
  ),
  sendFile: effect(
    'sendFile',
    'Send one explicitly selected external file, also as a voice or round video message.',
    messageInputs.sendFile,
    messageOutputs.sendFile,
  ),
  sendAlbum: effect(
    'sendAlbum',
    'Send at most ten explicitly selected external files.',
    messageInputs.sendAlbum,
    messageOutputs.sendAlbum,
  ),
  sendPoll: effect(
    'sendPoll',
    'Send a poll or a quiz.',
    messageInputs.sendPoll,
    messageOutputs.sendPoll,
  ),
  saveDraft: change(
    'saveDraft',
    'Leave unsent text in a chat for the account owner; empty text removes it.',
    messageInputs.saveDraft,
    messageOutputs.saveDraft,
  ),
  forwardMessages: effect(
    'forwardMessages',
    'Forward at most 50 messages; requires confirm=true and an allowed destination.',
    messageInputs.forwardMessages,
    messageOutputs.forwardMessages,
  ),
  copyChannel: effect(
    'copyChannel',
    'Copy accessible messages chronologically; requires confirm=true; interrupted writes are not automatically retried.',
    messageInputs.copyChannel,
    messageOutputs.copyChannel,
  ),
  react: change(
    'react',
    "Set or remove this account's reaction to a message.",
    messageInputs.react,
    messageOutputs.react,
  ),
  pinMessage: effect(
    'pinMessage',
    'Pin or unpin an existing message without notifications.',
    messageInputs.pinMessage,
    messageOutputs.pinMessage,
  ),
  markRead: change(
    'markRead',
    'Mark a dialog as read, fully or up to one message.',
    messageInputs.markRead,
    messageOutputs.markRead,
  ),
  clickButton: change(
    'clickButton',
    'Activate one explicitly selected message button.',
    messageInputs.clickButton,
    messageOutputs.clickButton,
  ),
};
