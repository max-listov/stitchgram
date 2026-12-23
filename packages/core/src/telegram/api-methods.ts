/**
 * Telegram methods that readApi and callApi accept. A method outside these lists is closed,
 * including every method that a library update adds. Add a method only after you read what it
 * returns and changes: a name that starts with "get" can press a button or return a secret.
 *
 * Closed on purpose: sign-in, passwords, sessions and keys; money, gifts and paid messages;
 * calls and secret chats; web logins and bot tokens; invite links; phone lookups; bot callbacks,
 * because clickButton checks the button first; methods that delete by ID without naming a chat;
 * deletion of whole chats; file parts and update state, which belong to the client itself.
 */
const names = (namespace: string, methods: string) =>
  methods
    .trim()
    .split(/\s+/)
    .map((method) => `${namespace}.${method}`);

export const readMethods = new Set([
  ...names(
    'account',
    `CheckUsername GetAccountTTL GetAutoDownloadSettings GetAutoSaveSettings GetChatThemes
		GetContactSignUpNotification GetContentSettings GetDefaultEmojiStatuses GetGlobalPrivacySettings
		GetNotifyExceptions GetNotifySettings GetPrivacy GetReactionsNotifySettings GetRecentEmojiStatuses
		GetSavedRingtones GetWallPapers`,
  ),
  ...names(
    'bots',
    'GetAdminedBots GetBotCommands GetBotInfo GetBotRecommendations GetPopularAppBots GetPreviewMedias',
  ),
  ...names(
    'channels',
    `CheckUsername ExportMessageLink GetAdminLog GetAdminedPublicChannels GetChannelRecommendations
		GetChannels GetFullChannel GetGroupsForDiscussion GetInactiveChannels GetLeftChannels GetMessageAuthor
		GetMessages GetParticipant GetParticipants GetSendAs`,
  ),
  ...names('chatlists', 'CheckChatlistInvite GetChatlistUpdates'),
  ...names('communities', 'GetJoinedCommunities'),
  ...names(
    'contacts',
    'GetBirthdays GetBlocked GetContactIDs GetContacts GetStatuses GetTopPeers ResolveUsername Search',
  ),
  ...names(
    'help',
    'GetAppConfig GetConfig GetCountriesList GetNearestDc GetPeerColors GetPeerProfileColors GetTimezonesList',
  ),
  ...names(
    'messages',
    `CheckChatInvite GetAdminsWithInvites GetAllDrafts GetAllStickers GetArchivedStickers
		GetAvailableEffects GetAvailableReactions GetChatInviteImporters GetChats GetCommonChats
		GetCustomEmojiDocuments GetDefaultHistoryTTL GetDefaultTagReactions GetDialogFilters GetDialogs
		GetDialogUnreadMarks GetDiscussionMessage GetEmojiKeywords GetEmojiStickers GetFactCheck GetFavedStickers
		GetFeaturedStickers GetForumTopics GetForumTopicsByID GetFullChat GetHistory GetMaskStickers
		GetMessageEditData GetMessageReactionsList GetMessageReadParticipants GetMessages GetMessagesReactions
		GetMyStickers GetOnlines GetOutboxReadDate GetPeerDialogs GetPeerSettings GetPersonalChannelHistory
		GetPinnedDialogs GetPinnedSavedDialogs GetPollResults GetPollVotes GetQuickReplies GetQuickReplyMessages
		GetRecentLocations GetRecentReactions GetRecentStickers GetReplies GetRichMessage GetSavedDialogs
		GetSavedDialogsByID GetSavedGifs GetSavedHistory GetSavedReactionTags GetScheduledHistory
		GetScheduledMessages GetSearchCounters GetSearchResultsCalendar GetSearchResultsPositions GetStickers
		GetStickerSet GetSuggestedDialogFilters GetTopReactions GetUnreadMentions GetUnreadPollVotes
		GetUnreadReactions Search SearchGlobal SearchSentMedia SearchStickers SearchStickerSets`,
  ),
  ...names('photos', 'GetUserPhotos'),
  ...names('premium', 'GetBoostsList GetBoostsStatus GetMyBoosts GetUserBoosts'),
  ...names(
    'stories',
    `CanSendStory GetAlbums GetAlbumStories GetChatsToSend GetPeerStories GetPinnedStories
		GetStoriesArchive GetStoriesByID GetStoriesViews GetStoryReactionsList GetStoryViewsList`,
  ),
  ...names('users', 'GetFullUser GetRequirementsToContact GetSavedMusic GetUsers'),
]);

/** Changes that speak to a person or in a chat. The reply policy checks every person in them. */
const addressed = new Set([
  ...names('contacts', 'AddContact'),
  ...names(
    'messages',
    `AddPollAnswer AppendTodoList CreateForumTopic EditForumTopic SendMessage SendScheduledMessages
		SendVote SetChatTheme SetHistoryTTL SetTyping StartBot ToggleTodoCompleted UnpinAllMessages`,
  ),
]);
/** Changes to this account's own view, or administration of a group or channel. */
const unaddressed = new Set([
  ...names(
    'account',
    'UpdateBirthday UpdateEmojiStatus UpdateNotifySettings UpdateProfile UpdateStatus',
  ),
  ...names(
    'channels',
    `EditBanned ReadMessageContents SetDiscussionGroup SetStickers ToggleAntiSpam
		ToggleAutotranslation ToggleForum ToggleJoinRequest ToggleJoinToSend ToggleParticipantsHidden
		TogglePreHistoryHidden ToggleSignatures ToggleSlowMode ToggleViewForumAsMessages UpdateColor
		UpdateEmojiStatus UpdateUsername`,
  ),
  ...names('contacts', 'Block DeleteContacts Unblock UpdateContactNote'),
  ...names('folders', 'EditPeerFolders'),
  ...names(
    'messages',
    `ClearAllDrafts EditChatDefaultBannedRights EditChatParticipantRank FaveSticker HideAllChatJoinRequests
		HideChatJoinRequest InstallStickerSet MarkDialogUnread MigrateChat ReadMentions ReadPollVotes ReadReactions
		ReorderPinnedDialogs ReorderPinnedForumTopics SaveDefaultSendAs SetChatAvailableReactions
		SetDefaultReaction ToggleDialogFilterTags ToggleDialogPin ToggleNoForwards ToggleSavedDialogPin
		TranscribeAudio TranslateText UninstallStickerSet UpdateDialogFilter UpdateDialogFiltersOrder
		UpdatePinnedForumTopic UpdateSavedReactionTag`,
  ),
  ...names('stories', 'ReadStories TogglePeerStoriesHidden'),
]);
export const writeMethods: ReadonlyMap<string, { addressed: boolean }> = new Map(
  [...addressed, ...unaddressed].map((name) => [
    name,
    { addressed: addressed.has(name) },
  ]),
);
