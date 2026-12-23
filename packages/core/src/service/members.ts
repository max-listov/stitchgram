import { AppError } from 'stitchkit/contract';
import { Api, type TelegramClient } from 'teleproto';
import { refusal } from '../core/errors';
import { isBasicGroup, isChannel, isPerson } from '../telegram/chat';
import { invokeTelegramEffect } from '../telegram/effect';
import { peer } from '../telegram/peer';
import { outboundPeer } from '../telegram/send-policy';
import type { OperationsOf } from './operations';

export function memberService(client: TelegramClient): OperationsOf<'setMember'> {
  const send = <R extends Api.AnyRequest>(request: R) =>
    invokeTelegramEffect(client, request);
  return {
    async setMember(p) {
      const chat = await peer(client, p.channel);
      // An invitation reaches the person, so it follows the same rule as a message.
      const user =
        p.action === 'add'
          ? await outboundPeer(client, p.user)
          : await peer(client, p.user);
      if (!isPerson(user)) throw refusal('user must be a person or a bot');
      const done = (applied = true) => ({
        ok: true as const,
        channel: String(p.channel),
        user: String(user.id),
        applied,
      });
      if (isBasicGroup(chat)) {
        const member = { chatId: chat.id, userId: user };
        if (p.action === 'add') {
          const { missingInvitees } = await send(
            new Api.messages.AddChatUser({ ...member, fwdLimit: 0 }),
          );
          return done(missingInvitees.length === 0);
        }
        if (p.action === 'ban' || p.action === 'unban')
          throw refusal('A basic group has no ban list; use remove');
        await send(
          p.action === 'remove'
            ? new Api.messages.DeleteChatUser(member)
            : new Api.messages.EditChatAdmin({
                ...member,
                isAdmin: p.action === 'promote',
              }),
        );
        return done();
      }
      if (!isChannel(chat)) throw refusal('Only groups and channels have members');
      const participant = await client.getInputEntity(user);
      const ban = (viewMessages: boolean) =>
        send(
          new Api.channels.EditBanned({
            channel: chat,
            participant,
            bannedRights: new Api.ChatBannedRights({
              viewMessages: viewMessages || undefined,
              untilDate: 0,
            }),
          }),
        );
      switch (p.action) {
        case 'add': {
          const { missingInvitees } = await send(
            new Api.channels.InviteToChannel({ channel: chat, users: [user] }),
          );
          return done(missingInvitees.length === 0);
        }
        case 'ban':
          await ban(true);
          return done();
        case 'unban':
          await ban(false);
          return done();
        case 'remove':
          // Telegram removes a member through a ban; lifting it lets the person return.
          await ban(true);
          await ban(false).catch((cause: unknown) => {
            throw new AppError('TELEGRAM_WRITE_OUTCOME_UNKNOWN', {
              message:
                'The person is removed, but the ban was not lifted. Use unban to let them return.',
              status: 409,
              retryable: false,
              cause,
            });
          });
          return done();
        case 'promote':
        case 'demote':
          await send(
            new Api.channels.EditAdmin({
              channel: chat,
              userId: user,
              rank: p.rank ?? '',
              adminRights: new Api.ChatAdminRights(
                Object.fromEntries((p.rights ?? []).map((right) => [right, true])),
              ),
            }),
          );
          return done();
      }
    },
  };
}
