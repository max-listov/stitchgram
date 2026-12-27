import { chatInputs, chatOutputs } from '../schemas/chats';
import { change, effect, local, read } from './endpoint';

export const chatEndpoints = {
  getMe: read(
    'getMe',
    'Show which Telegram account answers.',
    chatInputs.getMe,
    chatOutputs.getMe,
  ),
  getChat: read(
    'getChat',
    'Describe one person, bot, group or channel.',
    chatInputs.getChat,
    chatOutputs.getChat,
  ),
  findChats: read(
    'findChats',
    'Find a person, group or channel by name or username. The chats of the account come first, also when the name is typed in the other alphabet or with a mistake, and then what Telegram finds in public.',
    chatInputs.findChats,
    chatOutputs.findChats,
  ),
  iterDialogs: read(
    'iterDialogs',
    'List a bounded page of account dialogs.',
    chatInputs.iterDialogs,
    chatOutputs.iterDialogs,
  ),
  unreadDialogs: read(
    'unreadDialogs',
    'List a bounded set of unread dialogs; personalOnly defaults true.',
    chatInputs.unreadDialogs,
    chatOutputs.unreadDialogs,
  ),
  listContacts: read(
    'listContacts',
    'List saved contacts without phone numbers, up to 500. When total is higher, narrow the list with search.',
    chatInputs.listContacts,
    chatOutputs.listContacts,
  ),
  listMembers: read(
    'listMembers',
    'List members, administrators, bots or banned people of a group or channel.',
    chatInputs.listMembers,
    chatOutputs.listMembers,
  ),
  listTopics: read(
    'listTopics',
    'List forum topics of a group, up to 100. When total is higher, narrow the list with search.',
    chatInputs.listTopics,
    chatOutputs.listTopics,
  ),
  createChat: effect(
    'createChat',
    'Create a channel or a group.',
    chatInputs.createChat,
    chatOutputs.createChat,
  ),
  updateChat: change(
    'updateChat',
    'Change the title, description or slow mode of a group or channel.',
    chatInputs.updateChat,
    chatOutputs.updateChat,
  ),
  setChatPhoto: change(
    'setChatPhoto',
    'Replace a channel photo.',
    chatInputs.setChatPhoto,
    chatOutputs.setChatPhoto,
  ),
  updateDialog: change(
    'updateDialog',
    'Archive, pin or mute a dialog for this account only.',
    chatInputs.updateDialog,
    chatOutputs.updateDialog,
  ),
  joinChat: effect(
    'joinChat',
    'Join a public chat or accept an invite link.',
    chatInputs.joinChat,
    chatOutputs.joinChat,
  ),
  leaveChat: change(
    'leaveChat',
    'Leave a group or channel; requires confirm=true.',
    chatInputs.leaveChat,
    chatOutputs.leaveChat,
  ),
  setMember: change(
    'setMember',
    'Add, remove, ban, unban, promote or demote one person; requires confirm=true. An added person must pass the account reply policy.',
    chatInputs.setMember,
    chatOutputs.setMember,
  ),
  createInviteLink: effect(
    'createInviteLink',
    'Create an invite link; requires confirm=true.',
    chatInputs.createInviteLink,
    chatOutputs.createInviteLink,
  ),
  downloadProfilePhoto: local(
    'downloadProfilePhoto',
    'Save a profile photo to an explicit external path.',
    chatInputs.downloadProfilePhoto,
    chatOutputs.downloadProfilePhoto,
  ),
};
