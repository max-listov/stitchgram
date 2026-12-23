import { existsSync, statSync } from 'node:fs';
import { Api, type TelegramClient, utils } from 'teleproto';
import { CustomFile } from 'teleproto/client/uploads';
import { notUsable, refusal } from '../core/errors';
import { externalPath } from '../core/paths';
import { isBasicGroup, isChannel } from '../telegram/chat';
import { invokeTelegramEffect } from '../telegram/effect';
import { peer } from '../telegram/peer';
import type { OperationsOf } from './operations';

const FOREVER = 2 ** 31 - 1;
const seconds = (time: string) => Math.floor(Date.parse(time) / 1000);
export const inviteHash = (invite: string) =>
  invite.match(
    /^(?:(?:https?:\/\/)?(?:t|telegram)\.me\/(?:joinchat\/|\+)|tg:\/\/join\?invite=)?([A-Za-z0-9_-]{8,64})\/?$/,
  )?.[1];

export function chatWriteService(
  client: TelegramClient,
): OperationsOf<
  | 'createChat'
  | 'updateChat'
  | 'setChatPhoto'
  | 'updateDialog'
  | 'joinChat'
  | 'leaveChat'
  | 'createInviteLink'
  | 'downloadProfilePhoto'
> {
  const send = <R extends Api.AnyRequest>(request: R) =>
    invokeTelegramEffect(client, request);
  return {
    async createChat(p) {
      const result = await send(
        new Api.channels.CreateChannel({
          title: p.title,
          about: p.about,
          ...(p.kind === 'channel' ? { broadcast: true } : { megagroup: true }),
        }),
      );
      const created = 'chats' in result ? result.chats.at(0) : undefined;
      const channelId = created ? `-100${created.id}` : null;
      return { ok: true, title: p.title, channelId };
    },
    async updateChat(p) {
      const entity = await peer(client, p.channel);
      if (!isChannel(entity) && !isBasicGroup(entity))
        throw refusal('Only groups and channels can be changed');
      if (p.title !== undefined)
        await send(
          isChannel(entity)
            ? new Api.channels.EditTitle({ channel: entity, title: p.title })
            : new Api.messages.EditChatTitle({ chatId: entity.id, title: p.title }),
        );
      else if (p.about !== undefined)
        await send(
          new Api.messages.EditChatAbout({
            peer: await client.getInputEntity(entity),
            about: p.about,
          }),
        );
      else {
        if (!isChannel(entity) || !entity.megagroup)
          throw refusal('Slow mode exists only in supergroups');
        await send(
          new Api.channels.ToggleSlowMode({
            channel: entity,
            seconds: p.slowModeSeconds ?? 0,
          }),
        );
      }
      return { ok: true, channel: String(p.channel) };
    },
    async setChatPhoto(p) {
      const entity = await peer(client, p.channel);
      const file = externalPath(p.file);
      if (!existsSync(file)) throw notUsable('FILE_NOT_FOUND');
      const uploaded = await client.uploadFile({
        file: new CustomFile(file, statSync(file).size, file),
        workers: 1,
      });
      const photo = new Api.InputChatUploadedPhoto({ file: uploaded });
      await send(
        isBasicGroup(entity)
          ? new Api.messages.EditChatPhoto({ chatId: entity.id, photo })
          : new Api.channels.EditPhoto({ channel: entity, photo }),
      );
      return { ok: true, channel: String(p.channel), file };
    },
    async updateDialog(p) {
      const entity = await peer(client, p.channel);
      if (p.archived !== undefined)
        await send(
          new Api.folders.EditPeerFolders({
            folderPeers: [
              new Api.InputFolderPeer({
                peer: await client.getInputEntity(entity),
                folderId: p.archived ? 1 : 0,
              }),
            ],
          }),
        );
      else if (p.pinned !== undefined)
        await send(
          new Api.messages.ToggleDialogPin({
            pinned: p.pinned || undefined,
            peer: entity,
          }),
        );
      else
        await send(
          new Api.account.UpdateNotifySettings({
            peer: entity,
            settings: new Api.InputPeerNotifySettings({
              muteUntil: p.mutedUntil ? Math.min(seconds(p.mutedUntil), FOREVER) : 0,
            }),
          }),
        );
      return { ok: true, channel: String(p.channel) };
    },
    async joinChat(p) {
      const hash = p.invite === undefined ? undefined : inviteHash(p.invite);
      if (p.invite !== undefined && !hash)
        throw refusal('This is not a Telegram invite link');
      const entity = p.channel === undefined ? undefined : await peer(client, p.channel);
      if (entity && !isChannel(entity))
        throw refusal('Only a public group or channel can be joined by name');
      const request = hash
        ? new Api.messages.ImportChatInvite({ hash })
        : new Api.channels.JoinChannel({ channel: entity });
      try {
        const result = await send(request);
        // Telegram may ask the person to open a page of the group's bot first.
        if (!(result instanceof Api.messages.ChatInviteJoinResultOk))
          return { ok: true, status: 'requested', channelId: null };
        const joined = 'chats' in result.updates ? result.updates.chats.at(0) : entity;
        return {
          ok: true,
          status: 'joined',
          channelId: joined ? utils.getPeerId(joined) : null,
        };
      } catch (error) {
        if (
          error instanceof Error &&
          'errorMessage' in error &&
          error.errorMessage === 'INVITE_REQUEST_SENT'
        )
          return { ok: true, status: 'requested', channelId: null };
        throw error;
      }
    },
    async leaveChat(p) {
      const entity = await peer(client, p.channel);
      if (isChannel(entity))
        await send(new Api.channels.LeaveChannel({ channel: entity }));
      else if (isBasicGroup(entity))
        await send(
          new Api.messages.DeleteChatUser({
            chatId: entity.id,
            userId: new Api.InputUserSelf(),
          }),
        );
      else throw refusal('Only a group or channel can be left');
      return { ok: true, channel: String(p.channel) };
    },
    async createInviteLink(p) {
      const invite = await send(
        new Api.messages.ExportChatInvite({
          peer: await client.getInputEntity(await peer(client, p.channel)),
          title: p.title,
          expireDate: p.expiresAt === undefined ? undefined : seconds(p.expiresAt),
          usageLimit: p.usageLimit,
          requestNeeded: p.approval || undefined,
        }),
      );
      if (!(invite instanceof Api.ChatInviteExported))
        throw refusal('Telegram returned no link', 502);
      return { ok: true, link: invite.link };
    },
    async downloadProfilePhoto(p) {
      const entity = await peer(client, p.channel);
      const file = externalPath(p.file);
      const saved = await client.downloadProfilePhoto(entity, { outputFile: file });
      // The SDK returns an empty buffer and writes no file for a peer without a photo.
      if (typeof saved !== 'string')
        throw refusal('This chat has no profile photo.', 404);
      return { ok: true, file };
    },
  };
}
