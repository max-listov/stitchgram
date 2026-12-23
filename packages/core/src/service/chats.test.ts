import { expect, test } from 'bun:test';
import { telegramInputs } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { fixture, noUpdates, offlineClient } from '../testing/fixture-client';
import { chatReadService } from './chat-read';
import { chatWriteService, inviteHash } from './chat-write';
import { memberService } from './members';

const settings = new Api.PeerNotifySettings({});
const noPhoto = new Api.PhotoEmpty({ id: bigInt(0) });
const channelFull = new Api.ChannelFull({
  id: fixture.channel.id,
  about: 'News of the harbour',
  participantsCount: 12,
  readInboxMaxId: 0,
  readOutboxMaxId: 0,
  unreadCount: 0,
  chatPhoto: noPhoto,
  notifySettings: settings,
  botInfo: [],
  pts: 1,
  linkedChatId: fixture.group.id,
  pinnedMsgId: 5,
});
const invited = (missing: Api.MissingInvitee[] = []) =>
  new Api.messages.InvitedUsers({ updates: noUpdates(), missingInvitees: missing });

test('the account is named without its phone number', async () => {
  await using offline = offlineClient();
  const me = await chatReadService(offline.client).getMe({});
  expect(me).toEqual({
    ok: true,
    id: '42',
    name: 'Owner',
    username: null,
    bot: false,
    premium: false,
  });
});

test('chat details have one form for people, groups and channels', async () => {
  await using offline = offlineClient((request) => {
    if (request instanceof Api.channels.GetFullChannel)
      return new Api.messages.ChatFull({
        fullChat: channelFull,
        chats: [fixture.channel],
        users: [],
      });
    if (request instanceof Api.messages.GetFullChat)
      return new Api.messages.ChatFull({
        fullChat: new Api.ChatFull({
          id: fixture.basic.id,
          about: '',
          notifySettings: settings,
          participants: new Api.ChatParticipantsForbidden({ chatId: fixture.basic.id }),
        }),
        chats: [fixture.basic],
        users: [],
      });
    return undefined;
  });
  const read = chatReadService(offline.client);
  expect(await read.getChat({ channel: 'harbour_news' })).toEqual({
    ok: true,
    id: '-100700',
    kind: 'channel',
    title: 'Harbour News',
    username: 'harbour_news',
    about: 'News of the harbour',
    members: 12,
    forum: false,
    linkedChatId: '-100701',
    pinnedMessageId: 5,
  });
  expect(await read.getChat({ channel: '-702' })).toMatchObject({
    id: '-702',
    kind: 'group',
    members: 2,
    linkedChatId: null,
  });
  const list = (input: object) =>
    read.listMembers(telegramInputs.listMembers.parse(input));
  await expect(list({ channel: '-702' })).rejects.toMatchObject({ status: 403 });
  await expect(list({ channel: '-702', role: 'banned' })).rejects.toThrow(
    'no list of banned people',
  );
  await expect(list({ channel: 'nina_example' })).rejects.toThrow(
    'Only groups and channels',
  );
  await expect(
    read.listTopics(telegramInputs.listTopics.parse({ channel: 'harbour_news' })),
  ).rejects.toThrow('no topics');
});

test('members come in pages with their roles', async () => {
  await using offline = offlineClient((request) =>
    request instanceof Api.channels.GetParticipants
      ? new Api.channels.ChannelParticipants({
          count: 3,
          chats: [],
          users: [fixture.me, fixture.friend],
          participants: [
            new Api.ChannelParticipantCreator({
              userId: fixture.me.id,
              adminRights: new Api.ChatAdminRights({}),
            }),
            new Api.ChannelParticipant({ userId: fixture.friend.id, date: 0 }),
          ],
        })
      : undefined,
  );
  const list = (input: object) =>
    chatReadService(offline.client).listMembers(
      telegramInputs.listMembers.parse({ channel: '-100701', ...input }),
    );
  const page = await list({});
  expect(page.members.map(({ name, role }) => [name, role])).toEqual([
    ['Owner', 'owner'],
    ['Nina Example', 'member'],
  ]);
  expect(page).toMatchObject({ total: 3, nextOffset: 2 });
  expect(offline.last()).toMatchObject({ filter: new Api.ChannelParticipantsRecent() });
  expect((await list({ offset: 1, search: 'nina' })).nextOffset).toBeNull();
  expect(offline.last()).toMatchObject({
    filter: new Api.ChannelParticipantsSearch({ q: 'nina' }),
  });
  expect(JSON.stringify(page)).not.toContain('15550100');
});

test('contacts and search results are matched by name and username', async () => {
  await using offline = offlineClient((request) => {
    if (request instanceof Api.contacts.GetContacts)
      return new Api.contacts.Contacts({
        contacts: [],
        savedCount: 0,
        users: [fixture.stranger, fixture.friend],
      });
    if (request instanceof Api.contacts.Search)
      return new Api.contacts.Found({
        myResults: [new Api.PeerUser({ userId: fixture.friend.id })],
        results: [new Api.PeerUser({ userId: fixture.stranger.id })],
        chats: [],
        users: [fixture.stranger, fixture.friend],
      });
    return undefined;
  });
  const read = chatReadService(offline.client);
  const contacts = await read.listContacts(
    telegramInputs.listContacts.parse({ search: 'NINA_' }),
  );
  expect(contacts).toMatchObject({
    total: 1,
    contacts: [{ id: '501', name: 'Nina Example' }],
  });
  const { chats } = await read.findChats(
    telegramInputs.findChats.parse({ query: 'example' }),
  );
  expect(chats.map(({ id, known }) => [id, known])).toEqual([
    ['501', true],
    ['502', false],
  ]);
});

test('a chat is created and changed one field at a time', async () => {
  await using offline = offlineClient((request) =>
    request instanceof Api.messages.EditChatAbout ? true : noUpdates([fixture.channel]),
  );
  const write = chatWriteService(offline.client);
  expect(
    await write.createChat(
      telegramInputs.createChat.parse({ title: 'News', kind: 'channel' }),
    ),
  ).toEqual({ ok: true, title: 'News', channelId: '-100700' });
  expect(offline.last()).toMatchObject({ broadcast: true });
  await write.createChat(
    telegramInputs.createChat.parse({ title: 'Talk', kind: 'group' }),
  );
  expect(offline.last()).toMatchObject({ megagroup: true });
  await write.updateChat({ channel: 'harbour_news', title: 'Port' });
  expect(offline.last()).toBeInstanceOf(Api.channels.EditTitle);
  await write.updateChat({ channel: '-702', title: 'Port' });
  expect(offline.last()).toBeInstanceOf(Api.messages.EditChatTitle);
  await write.updateChat({ channel: '-702', about: '' });
  expect(offline.last()).toBeInstanceOf(Api.messages.EditChatAbout);
  const before = offline.requests.length;
  await expect(
    write.updateChat({ channel: 'harbour_news', slowModeSeconds: 10 }),
  ).rejects.toThrow('only in supergroups');
  await expect(write.updateChat({ channel: 'nina_example', title: 'x' })).rejects.toThrow(
    'Only groups and channels',
  );
  expect(offline.requests).toHaveLength(before);
  const accepts = (input: object) =>
    telegramInputs.updateChat.safeParse({ channel: 'x', ...input }).success;
  expect([
    accepts({}),
    accepts({ title: 'a', about: 'b' }),
    accepts({ slowModeSeconds: 11 }),
    accepts({ slowModeSeconds: 0 }),
  ]).toEqual([false, false, false, true]);
});

test('an invite link is read strictly, and joining reports a request', async () => {
  for (const link of [
    'https://t.me/+AbCdEf12345',
    't.me/joinchat/AbCdEf12345',
    'tg://join?invite=AbCdEf12345',
    'AbCdEf12345',
  ])
    expect(inviteHash(link)).toBe('AbCdEf12345');
  for (const other of [
    'https://example.com/+AbCdEf12345',
    'https://t.me/harbour_news',
    'https://t.me/+AbCdEf12345?x=1',
    'short',
  ])
    expect(inviteHash(other)).toBeUndefined();
  await using offline = offlineClient((request) => {
    if (request instanceof Api.messages.ImportChatInvite)
      throw Object.assign(new Error('sent'), { errorMessage: 'INVITE_REQUEST_SENT' });
    return new Api.messages.ChatInviteJoinResultOk({
      updates: noUpdates([fixture.channel]),
    });
  });
  const { joinChat } = chatWriteService(offline.client);
  expect(await joinChat({ channel: 'harbour_news' })).toEqual({
    ok: true,
    status: 'joined',
    channelId: '-100700',
  });
  expect(await joinChat({ invite: 'https://t.me/+AbCdEf12345' })).toEqual({
    ok: true,
    status: 'requested',
    channelId: null,
  });
  const before = offline.requests.length;
  await expect(joinChat({ invite: 'https://example.com/+AbCdEf12345' })).rejects.toThrow(
    'not a Telegram invite link',
  );
  await expect(joinChat({ channel: 'nina_example' })).rejects.toThrow(
    'Only a public group or channel',
  );
  expect(offline.requests).toHaveLength(before);
  expect(telegramInputs.joinChat.safeParse({}).success).toBe(false);
  expect(telegramInputs.joinChat.safeParse({ channel: 'a', invite: 'b' }).success).toBe(
    false,
  );
});

test("member changes use the method of the group's kind", async () => {
  await using offline = offlineClient((request) => {
    if (request instanceof Api.messages.AddChatUser) return invited();
    if (request instanceof Api.channels.InviteToChannel)
      return invited([new Api.MissingInvitee({ userId: fixture.friend.id })]);
    if (request instanceof Api.messages.EditChatAdmin) return true;
    return noUpdates();
  });
  const set = (input: object) =>
    memberService(offline.client).setMember(
      telegramInputs.setMember.parse({ confirm: true, ...input }),
    );
  expect(
    await set({ channel: '-702', user: 'nina_example', action: 'add' }),
  ).toMatchObject({ applied: true });
  expect(
    await set({ channel: '-100701', user: 'nina_example', action: 'add' }),
  ).toMatchObject({ applied: false });
  await set({
    channel: '-100701',
    user: 'sam_example',
    action: 'promote',
    rights: ['pinMessages'],
    rank: 'Helper',
  });
  const promoted = offline.last();
  if (!(promoted instanceof Api.channels.EditAdmin)) throw new Error('wrong request');
  expect(promoted.adminRights.pinMessages).toBe(true);
  expect(promoted.adminRights.banUsers).toBeFalsy();
  await set({ channel: '-100701', user: 'sam_example', action: 'demote' });
  expect(offline.last()).toMatchObject({ rank: '' });
  const start = offline.requests.length;
  await set({ channel: '-100701', user: 'sam_example', action: 'remove' });
  expect(
    offline.requests
      .slice(start)
      .map(
        (request) =>
          request instanceof Api.channels.EditBanned &&
          request.bannedRights.viewMessages === true,
      ),
  ).toEqual([true, false]);

  const before = offline.requests.length;
  await expect(
    set({ channel: '-100701', user: 'sam_example', action: 'add' }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    set({ channel: '-702', user: 'nina_example', action: 'ban' }),
  ).rejects.toThrow('no ban list');
  await expect(
    set({ channel: '-100701', user: 'harbour_news', action: 'ban' }),
  ).rejects.toThrow('must be a person or a bot');
  expect(offline.requests).toHaveLength(before);
  const accepts = (input: object) =>
    telegramInputs.setMember.safeParse({
      channel: 'x',
      user: 'y',
      confirm: true,
      ...input,
    }).success;
  expect([
    accepts({ action: 'promote' }),
    accepts({ action: 'ban', rights: ['banUsers'] }),
    accepts({ action: 'demote', rank: 'x' }),
    accepts({ action: 'ban', confirm: undefined }),
  ]).toEqual([false, false, false, false]);
});

test('the chat list changes only for its owner, and leaving has two forms', async () => {
  await using offline = offlineClient((request) =>
    request instanceof Api.messages.ToggleDialogPin ||
    request instanceof Api.account.UpdateNotifySettings
      ? true
      : noUpdates(),
  );
  const write = chatWriteService(offline.client);
  await write.updateDialog({ channel: 'sam_example', archived: true });
  expect(offline.last()).toMatchObject({ folderPeers: [{ folderId: 1 }] });
  await write.updateDialog({ channel: 'sam_example', pinned: false });
  expect(offline.last()).toBeInstanceOf(Api.messages.ToggleDialogPin);
  await write.updateDialog({
    channel: 'sam_example',
    mutedUntil: '2099-01-01T00:00:00Z',
  });
  expect(offline.last()).toMatchObject({ settings: { muteUntil: 2 ** 31 - 1 } });
  await write.updateDialog({ channel: 'sam_example', mutedUntil: null });
  expect(offline.last()).toMatchObject({ settings: { muteUntil: 0 } });
  await write.leaveChat({ channel: 'harbour_news', confirm: true });
  expect(offline.last()).toBeInstanceOf(Api.channels.LeaveChannel);
  await write.leaveChat({ channel: '-702', confirm: true });
  expect(offline.last()).toBeInstanceOf(Api.messages.DeleteChatUser);
  await expect(
    write.leaveChat({ channel: 'nina_example', confirm: true }),
  ).rejects.toThrow('Only a group or channel');
});

test('a removal that leaves the ban in place says so', async () => {
  await using offline = offlineClient((request) => {
    if (request instanceof Api.channels.EditBanned && !request.bannedRights.viewMessages)
      throw new Error('FLOOD_WAIT');
    return undefined;
  });
  await expect(
    memberService(offline.client).setMember(
      telegramInputs.setMember.parse({
        channel: '-100701',
        user: 'sam_example',
        action: 'remove',
        confirm: true,
      }),
    ),
  ).rejects.toMatchObject({
    code: 'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
    message: expect.stringContaining('Use unban'),
  });
});
