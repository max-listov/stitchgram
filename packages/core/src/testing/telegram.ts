import type { testCall, testGrantInput, testResult } from '@stitchgram/shared';
import bigInt from 'big-integer';
import { Api, type TelegramClient } from 'teleproto';
import type { z } from 'zod';
import { HttpError } from '../core/errors';
import { createLogger } from '../core/logger';
import { safeCause } from '../core/safe-cause';
import {
  buttonNavigation,
  messageButtonRows,
  safeNavigation,
  selectMessageButton,
} from '../telegram/buttons';
import {
  requireTelegramConnection,
  TelegramUnavailableError,
} from '../telegram/connection';
import { invokeTelegramEffect } from '../telegram/effect';
import { classifyMtprotoFailure } from '../telegram/failure';
import { downloadScopedMedia, uploadedMedia } from './media';
import { dto } from './message';
import { sentMessageId } from './receipt';
import { digest, TestRefusal, type TestStore } from './store';

const log = createLogger('stitchgram:testing');

type Grant = ReturnType<TestStore['get']>;
export function testingTelegram(client: TelegramClient, store: TestStore) {
  const busy = new Set<string>();
  // Telegram needs an access hash. Resolve a cache miss by username and
  // verify the numeric peer before granting access or dispatching an action.
  async function cached(peer: string) {
    try {
      return await client.getEntity(bigInt(peer));
    } catch (error) {
      if (error instanceof Error && /Could not find the input entity/.test(error.message))
        return null;
      throw error;
    }
  }
  async function byUsername(peer: string, username: string) {
    try {
      const found = await client.invoke(new Api.contacts.ResolveUsername({ username }));
      return found.users.find((user) => String(user.id) === peer) ?? null;
    } catch (error) {
      const failure = classifyMtprotoFailure(error);
      if (failure.kind === 'permanent')
        throw new TestRefusal(
          'BOT_USERNAME_NOT_FOUND',
          `Telegram could not find @${username}. Check the bot username.`,
          404,
        );
      throw error;
    }
  }
  async function bot(peer: string, username?: string) {
    const entity =
      (await cached(peer)) ?? (username ? await byUsername(peer, username) : null);
    if (!entity)
      throw new TestRefusal(
        'BOT_UNKNOWN_TO_ACCOUNT',
        username
          ? `Bot @${username} does not match peer ${peer}. Check the account.`
          : `Bot ${peer} is unknown to this account. Provide botUsername to resolve it through Telegram.`,
        404,
      );
    if (!(entity instanceof Api.User) || !entity.bot || String(entity.id) !== peer)
      throw new TestRefusal('BOT_IDENTITY_MISMATCH');
    return entity;
  }
  function belongs(m: Api.Message, g: Grant) {
    if (
      !(m.peerId instanceof Api.PeerUser) ||
      String(m.peerId.userId) !== g.peer ||
      m.id <= g.minMessageId
    )
      throw new TestRefusal('MESSAGE_OUTSIDE_SCOPE');
    return m;
  }
  async function message(entity: Api.User, g: Grant, id: number) {
    store.current(g.id);
    if (id <= g.minMessageId) throw new TestRefusal('MESSAGE_OUTSIDE_SCOPE');
    const m = (await client.getMessages(entity, { ids: [id] }))[0];
    if (!(m instanceof Api.Message) || m.id !== id)
      throw new TestRefusal('MESSAGE_NOT_FOUND');
    return belongs(m, g);
  }
  return {
    async issue(input: z.infer<typeof testGrantInput>) {
      const me = await client.getMe();
      const entity = await bot(input.peer, input.botUsername);
      const latest = (await client.getMessages(entity, { limit: 1 }))[0];
      return store.issue(
        input,
        String(me.id),
        entity.username ?? entity.firstName ?? input.peer,
        input.includeHistory ? 0 : (latest?.id ?? 0),
      );
    },
    async run(
      id: string,
      input: z.infer<typeof testCall>,
      signal?: AbortSignal,
    ): Promise<z.infer<typeof testResult>> {
      const lease = store.current(id);
      const replayed = store.replay(id, input.actionKey, input.action);
      if (replayed) return replayed;
      if (busy.has(`${lease.account}:${lease.peer}`)) throw new TestRefusal('BOT_BUSY');
      busy.add(`${lease.account}:${lease.peer}`);
      let reserved = false;
      let dispatched = false;
      try {
        const reservation = store.reserve(id, input.actionKey, input.action);
        if (reservation.existing) return reservation.existing;
        reserved = true;
        requireTelegramConnection(client);
        const g = reservation.grant;
        const me = await client.getMe();
        if (String(me.id) !== g.account) throw new TestRefusal('ACCOUNT_CHANGED');
        const entity = await bot(g.peer, g.botUsername);
        const a = input.action;
        const result: z.infer<typeof testResult> = {
          actionKey: input.actionKey,
          outcome: 'succeeded',
        };
        // Recheck after network preparation, immediately before each SDK dispatch.
        const current = () => {
          signal?.throwIfAborted();
          requireTelegramConnection(client);
          return store.current(id);
        };
        if (a.operation === 'history') {
          current();
          const messages = await client.getMessages(entity, { limit: a.limit });
          current();
          result.messages = messages
            .filter(
              (m): m is Api.Message => m instanceof Api.Message && m.id > g.minMessageId,
            )
            .map((m) => dto(belongs(m, g)));
        } else if (a.operation === 'message') {
          current();
          const m = await message(entity, g, a.messageId);
          current();
          result.messages = [dto(m)];
        } else if (a.operation === 'send') {
          current();
          const randomId = bigInt(digest(`${g.id}:${input.actionKey}`).slice(0, 15), 16);
          const peer = await client.getInputEntity(entity);
          current();
          dispatched = true;
          const sent = await invokeTelegramEffect(
            client,
            new Api.messages.SendMessage({
              peer,
              message: a.text,
              randomId,
              noWebpage: true,
            }),
            signal,
          );
          result.messageId = sentMessageId(sent, g.peer, randomId);
        } else if (a.operation === 'upload') {
          current();
          const media = await uploadedMedia(client, a, current, signal);
          const peer = await client.getInputEntity(entity);
          current();
          dispatched = true;
          const randomId = bigInt(digest(`${g.id}:${input.actionKey}`).slice(0, 15), 16);
          const sent = await invokeTelegramEffect(
            client,
            new Api.messages.SendMedia({
              peer,
              media,
              message: a.caption ?? '',
              randomId,
            }),
            signal,
          );
          result.messageId = sentMessageId(sent, g.peer, randomId);
        } else if (a.operation === 'click') {
          const m = await message(entity, g, a.messageId);
          const selected = (() => {
            try {
              return selectMessageButton(messageButtonRows(m), a);
            } catch (error) {
              if (error instanceof HttpError) throw new TestRefusal('STALE_BUTTON');
              throw error;
            }
          })();
          const b = selected.button;
          if (selected.view.fingerprint !== a.fingerprint)
            throw new TestRefusal('STALE_BUTTON');
          if (selected.view.kind === 'blocked')
            throw new TestRefusal('BUTTON_TYPE_DENIED');
          const navigation = buttonNavigation(b);
          if (navigation) {
            if (!g.allowLinks) throw new TestRefusal('BUTTON_TYPE_DENIED');
            current();
            result.navigation = navigation;
            return store.finish(id, result);
          }
          if (
            (!(b.type instanceof Api.InlineButtonTypeCallback) &&
              !(b.type instanceof Api.ButtonTypeDefault)) ||
            (b.type instanceof Api.InlineButtonTypeCallback && b.type.requiresPassword)
          )
            throw new TestRefusal('BUTTON_TYPE_DENIED');
          const peer = await client.getInputEntity(entity);
          current();
          if (b.type instanceof Api.InlineButtonTypeCallback) {
            dispatched = true;
            const answer = await invokeTelegramEffect(
              client,
              new Api.messages.GetBotCallbackAnswer({
                peer,
                msgId: m.id,
                data: b.type.data,
              }),
              signal,
            );
            result.callbackText = answer.message ?? '';
            if (g.allowLinks && answer.url)
              result.navigation = safeNavigation(answer.url);
          } else {
            dispatched = true;
            const sent = await invokeTelegramEffect(
              client,
              new Api.messages.SendMessage({
                peer,
                message: selected.view.text,
                randomId: bigInt(digest(`${g.id}:${input.actionKey}`).slice(0, 15), 16),
                noWebpage: true,
              }),
              signal,
            );
            result.messageId = sentMessageId(
              sent,
              g.peer,
              bigInt(digest(`${g.id}:${input.actionKey}`).slice(0, 15), 16),
            );
          }
        } else {
          const m = await message(entity, g, a.messageId);
          current();
          result.media = await downloadScopedMedia(client, m, a, current, signal);
        }
        return store.finish(id, result);
      } catch (e) {
        if (!reserved) throw e;
        const failure = classifyMtprotoFailure(e);
        const write =
          input.action.operation === 'send' ||
          input.action.operation === 'click' ||
          input.action.operation === 'upload';
        const unavailable = e instanceof TelegramUnavailableError;
        const refused =
          !dispatched ||
          unavailable ||
          e instanceof TestRefusal ||
          failure.kind !== 'ambiguous' ||
          !write;
        const code =
          e instanceof TestRefusal
            ? e.code
            : unavailable
              ? 'TELEGRAM_UNAVAILABLE'
              : failure.kind === 'retry-after'
                ? 'TELEGRAM_RETRY_AFTER'
                : failure.kind === 'permanent'
                  ? 'TELEGRAM_REFUSED'
                  : write && dispatched
                    ? 'TELEGRAM_OUTCOME_UNKNOWN'
                    : write
                      ? 'TELEGRAM_PREPARATION_FAILED'
                      : 'TELEGRAM_READ_FAILED';
        log[refused ? 'warn' : 'error']('test action failed', {
          grantId: id,
          operation: input.action.operation,
          account: lease.account,
          code,
          cause: safeCause(e),
        });
        return store.finish(id, {
          actionKey: input.actionKey,
          outcome: refused ? 'refused' : 'unknown',
          code,
          ...(failure.kind === 'retry-after'
            ? { retryAfterMs: failure.retryAfterMs }
            : {}),
        });
      } finally {
        busy.delete(`${lease.account}:${lease.peer}`);
      }
    },
  };
}
