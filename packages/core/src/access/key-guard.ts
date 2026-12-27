import {
  type Approval,
  type ChatKey,
  type ChatKeyChat,
  messageSchema,
  telegramContract,
  telegramInputs,
  telegramOutputs,
} from '@stitchgram/shared';
import type { RuntimeContext } from 'stitchkit/contract';
import { AppError } from 'stitchkit/contract';
import type { ServiceDef } from 'stitchkit/server';
import { z } from 'zod';
import { failureOf } from '../activity/classify';
import { callOriginOf } from '../activity/journal';
import { bareName, type KnownPeer, type KnownPeers } from '../activity/peers';
import { HttpError, notUsable } from '../core/errors';
import type { VisibleChats } from '../service/operations';
import { selectMessageButton } from '../telegram/buttons';
import { privateFields } from '../telegram/private-fields';
import { SERVICE_CHAT } from '../telegram/service-chat';
import { keyRules } from './key-rules';
import type { ChatKeyStore } from './key-store';
import { principalOf } from './principal';

const PREVIEWED = 10;
const PREVIEW_LENGTH = 300;

const refuse = (
  code: string,
  message: string,
  status = 403,
  details?: Record<string, string | number>,
) =>
  new AppError(code, {
    message,
    status,
    retryable: false,
    ...(details ? { details } : {}),
  });
const chatClosed = () => refuse('KEY_CHAT_CLOSED', 'This key does not open this chat.');

/** Calls that the owner allowed. The service makes these contexts itself, so a caller cannot imitate one. */
const allowed = new WeakSet<object>();

type Fields = Record<string, unknown>;
const fields = z.record(z.string(), z.unknown());
const operationOf = (name: string) => {
  const rule = Object.entries(keyRules).find(([key]) => key === name)?.[1];
  const endpoint = Object.entries(telegramContract.endpoints).find(
    ([key]) => key === name,
  )?.[1];
  return rule && rule !== 'closed' && endpoint
    ? { rule, write: endpoint.meta.externalEffect, input: endpoint.input }
    : null;
};
type OpenOperation = NonNullable<ReturnType<typeof operationOf>>;
/** What happens without this field. The owner does not need to read it. */
function isDefault(schema: OpenOperation['input'], name: string, value: unknown) {
  const field =
    schema instanceof z.ZodObject
      ? Object.entries<unknown>(schema.shape).find(([key]) => key === name)?.[1]
      : undefined;
  return (
    field instanceof z.ZodDefault &&
    JSON.stringify(field.def.defaultValue) === JSON.stringify(value)
  );
}
const shortened = (text: string) =>
  text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH)}…` : text;
/** Whether a key for chosen chats can ever call this operation. */
export const opensForKeys = (name: string, writes: boolean) => {
  const found = operationOf(name);
  return !!found && (writes || !found.write);
};

const hidden = new Set(privateFields);
/** Telegram's own copy of a message can hold phone numbers and access data. A key does not need them. */
function withoutPrivate(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPrivate);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !hidden.has(key))
      .map(([key, item]) => [key, withoutPrivate(item)]),
  );
}

export interface KeyGuardSource {
  store: ChatKeyStore;
  accountId: string;
  peers: Pick<KnownPeers, 'get' | 'id'>;
  /** Asks Telegram who has this username. */
  findUsername(username: string): Promise<KnownPeer | null>;
  /** Refuses a person outside the account's recipient list. */
  assertRecipient(id: string): Promise<void>;
}

/** The account service for every caller. The owner passes; a key reaches only its chats. */
export function guardChatKeys(service: ServiceDef, source: KeyGuardSource): ServiceDef {
  const { store, peers } = source;

  /** The chat's ID. Names are compared only with the key's own chats, so a key cannot probe the account. */
  async function chatId(key: ChatKey, value: unknown): Promise<string> {
    const written = z.union([z.string(), z.number()]).transform(String).parse(value);
    const name = bareName(written).toLowerCase();
    const numeric = /^-?\d{1,20}$/.test(name)
      ? String(BigInt(name))
      : name === 'me'
        ? source.accountId
        : null;
    if (key.chats) {
      const found = key.chats.find((chat) =>
        numeric !== null
          ? chat.id === numeric
          : (peers.get(chat.id)?.username ?? chat.username)?.toLowerCase() === name,
      );
      if (!found) throw chatClosed();
      return found.id;
    }
    const id =
      numeric ??
      peers.id(name) ??
      (/^[a-z]\w{3,31}$/.test(name) ? (await source.findUsername(name))?.id : undefined);
    if (id === undefined || id === SERVICE_CHAT) throw chatClosed();
    return id;
  }
  const describe = (key: ChatKey, id: string): ChatKeyChat => {
    const peer = peers.get(id);
    return peer
      ? { id, title: peer.title, username: peer.username }
      : (key.chats?.find((chat) => chat.id === id) ?? { id, title: id, username: null });
  };
  /** The messages that the owner decides about. An ID from another chat fails here. */
  async function preview(
    ctx: RuntimeContext,
    channel: unknown,
    input: Fields,
    scheduled = false,
  ): Promise<Approval['messages']> {
    const ids = z.array(z.number()).parse(input.messageIds ?? [input.messageId]);
    const read = scheduled
      ? await service.methods.listScheduled?.handler({ ...ctx, input: { channel } })
      : await service.methods.getMessages?.handler({
          ...ctx,
          input: { channel, messageIds: ids },
        });
    const messages = z
      .object({
        messages: z.array(messageSchema.pick({ id: true, text: true, mediaType: true })),
      })
      .parse(read)
      .messages.filter(({ id }) => ids.includes(id));
    if (messages.length < new Set(ids).size)
      throw refuse(
        'MESSAGE_NOT_FOUND',
        'A message ID does not belong to this chat.',
        404,
      );
    return messages.slice(0, PREVIEWED).map(({ id, text, mediaType }) => ({
      id,
      text: shortened(text) || (mediaType ? `[${mediaType}]` : ''),
    }));
  }
  /** The bot can change its buttons while the request waits. The fingerprint ties the press to the one that the owner sees. */
  async function button(ctx: RuntimeContext, input: Fields) {
    const { channel, messageId, fingerprint, ...selector } =
      telegramInputs.clickButton.parse(input);
    const read = await service.methods.getButtons?.handler({
      ...ctx,
      input: { channel, messageId },
    });
    const rows = telegramOutputs.getButtons
      .parse(read)
      .buttons.map((row) => row.map((view) => ({ view })));
    try {
      const { view } = selectMessageButton(rows, selector);
      if (fingerprint !== undefined && fingerprint !== view.fingerprint)
        throw notUsable('BUTTON_CHANGED');
      return {
        input: { channel, messageId, ...selector, fingerprint: view.fingerprint },
        label: view.text,
      };
    } catch (error) {
      if (error instanceof HttpError)
        throw refuse(error.code, error.message, error.status);
      throw error;
    }
  }
  async function ask(
    ctx: RuntimeContext,
    key: ChatKey,
    operation: string,
    { rule, input: schema }: OpenOperation,
    asked: Fields,
  ) {
    // A key without room gets its refusal before Telegram is asked anything.
    store.admit(key.id);
    if (rule.reaches) await source.assertRecipient(String(asked[rule.reaches]));
    const messages = rule.touches
      ? await preview(ctx, asked[rule.touches], asked, rule.scheduled)
      : [];
    const pressed = operation === 'clickButton' ? await button(ctx, asked) : null;
    const input: Fields = pressed?.input ?? asked;
    const shown: Fields = pressed
      ? { messageId: input.messageId, button: pressed.label }
      : input;
    const { to = input.channel, from } = input;
    const { id, expiresAt } = store.ask(key.id, {
      operation,
      input,
      messages,
      conversation: callOriginOf(ctx).client?.conversation ?? null,
      chat: describe(key, String(to)),
      fields: [
        ...(from === undefined
          ? []
          : [{ name: 'from', value: describe(key, String(from)).title }]),
        ...Object.entries(shown)
          .filter(
            ([name, value]) =>
              !['channel', 'from', 'to', 'confirm'].includes(name) &&
              value !== undefined &&
              !isDefault(schema, name, value),
          )
          .map(([name, value]) => ({
            name,
            value: typeof value === 'string' ? value : JSON.stringify(value),
          })),
      ],
    });
    return refuse(
      'APPROVAL_REQUIRED',
      `The owner must approve this write. Do not repeat it: the service sends it after the approval. Read the result with approvalId ${id}.`,
      403,
      { approvalId: id, expiresAt },
    );
  }

  return {
    ...service,
    methods: Object.fromEntries(
      Object.entries(service.methods).map(([name, method]) => [
        name,
        {
          ...method,
          async handler(ctx: RuntimeContext) {
            const principal = principalOf(ctx);
            if (principal?.kind === 'operator') return method.handler(ctx);
            if (principal?.kind !== 'chats')
              throw refuse('FORBIDDEN', 'This key does not open account operations.');
            const key = store.current(principal.keyId);
            const found = operationOf(name);
            if (!found)
              throw refuse(
                'KEY_OPERATION_CLOSED',
                'Keys for chosen chats cannot use this operation.',
              );
            const { rule, write } = found;
            if (write && key.writing === 'deny')
              throw refuse('KEY_READ_ONLY', 'This key can only read.');
            const input: Fields = { ...fields.parse(ctx.input) };
            const closed = (rule.closed ?? []).filter(
              (field) => input[field] !== undefined,
            );
            if (closed.length)
              throw refuse(
                'KEY_FIELD_CLOSED',
                `Keys for chosen chats cannot use ${closed.join(', ')}.`,
              );
            for (const field of rule.chats)
              input[field] = await chatId(key, input[field]);
            if (write && key.writing === 'ask' && !allowed.has(ctx))
              throw await ask(ctx, key, name, found, input);
            store.spend(key.id, write);
            const visible: VisibleChats = (id) =>
              key.chats ? key.chats.some((chat) => chat.id === id) : id !== SERVICE_CHAT;
            return withoutPrivate(await method.handler({ ...ctx, input, visible }));
          },
        },
      ]),
    ),
  };
}

/** Makes one allowed call as its key, so the key, its chats, its limits and the recipient list are checked again. */
export async function runApproved(
  store: ChatKeyStore,
  id: string,
  call: (operation: string, ctx: RuntimeContext) => Promise<unknown>,
): Promise<Approval> {
  const { approval, input } = store.decide(id, true);
  const ctx: RuntimeContext = {
    params: undefined,
    input,
    source: 'http',
    principal: { kind: 'chats', keyId: approval.key.id },
  };
  allowed.add(ctx);
  try {
    return store.finish(id, {
      state: 'succeeded',
      code: null,
      result: await call(approval.operation, ctx),
    });
  } catch (error) {
    const { outcome, code } = failureOf(error, 'effect');
    return store.finish(id, {
      state: outcome === 'refused' || outcome === 'failed' ? outcome : 'unknown',
      code,
    });
  }
}
