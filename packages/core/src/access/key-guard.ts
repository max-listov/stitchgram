import { AsyncLocalStorage } from 'node:async_hooks';
import { basename } from 'node:path';
import {
  type Approval,
  type ApprovalCaller,
  type ApprovalRecipient,
  type ChatKey,
  type ChatKeyChat,
  messageSchema,
  OPERATOR_APPROVAL_KEY,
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
import { normalizeBatchMessages, scheduleSeconds } from '../service/send';
import { selectMessageButton } from '../telegram/buttons';
import { privateFields } from '../telegram/private-fields';
import { withApprovedRecipients } from '../telegram/send-policy';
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

/** Runs only inside `runApproved`. Survives context cloning in routers/recorders and cannot be forged externally. */
const approvedCall = new AsyncLocalStorage<boolean>();
const isApprovedCall = () => approvedCall.getStore() === true;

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

/** Extracts human-readable caller metadata (agent, project, session) from the request origin. */
function callerOf(ctx: RuntimeContext): ApprovalCaller | null {
  const origin = callOriginOf(ctx);
  const client = origin.client;
  const agent =
    client?.harness ??
    ctx.mcp?.clientInfo?.name ??
    client?.app ??
    origin.process?.command ??
    null;
  const project = client?.cwd ? basename(client.cwd) || null : null;
  const session = client?.session ?? null;
  if (!agent && !project && !session) return null;
  return { agent, project, session };
}

export interface InspectedRecipient {
  id: string;
  title: string;
  username: string | null;
  personal: boolean;
  outsideAllowlist: boolean;
}

export interface KeyGuardSource {
  store: ChatKeyStore;
  accountId: string;
  peers: Pick<KnownPeers, 'get' | 'id'>;
  /** Asks Telegram who has this username. */
  findUsername(username: string): Promise<KnownPeer | null>;
  /** Resolves a recipient and reports whether it is a personal contact outside the account's allowlist. */
  inspectRecipient(id: string | number): Promise<InspectedRecipient>;
  /** Verifies that quoted message IDs belong to the target chat. */
  checkQuoted?(id: string, messageIds: number[]): Promise<void>;
}

/** The account service for every caller. Enforces chat keys, one-time approvals for new personal recipients, and 1..N batch sends. */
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
  const describe = (key: ChatKey | null, id: string): ChatKeyChat => {
    const peer = peers.get(id);
    return peer
      ? { id, title: peer.title, username: peer.username }
      : (key?.chats?.find((chat) => chat.id === id) ?? { id, title: id, username: null });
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
  async function askSingle(
    ctx: RuntimeContext,
    key: ChatKey | null,
    operation: string,
    { rule, input: schema }: OpenOperation,
    asked: Fields,
    inspected?: InspectedRecipient,
  ) {
    const keyId = key?.id ?? OPERATOR_APPROVAL_KEY;
    // A key without room gets its refusal before Telegram is asked anything.
    store.admit(keyId);
    const recipient =
      inspected ??
      (rule.reaches
        ? await source.inspectRecipient(String(asked[rule.reaches]))
        : undefined);
    const messages = rule.touches
      ? await preview(ctx, asked[rule.touches], asked, rule.scheduled)
      : [];
    const pressed = operation === 'clickButton' ? await button(ctx, asked) : null;
    const baseInput: Fields = pressed?.input ?? asked;
    const input: Fields =
      recipient && rule.reaches
        ? { ...baseInput, [rule.reaches]: recipient.id }
        : baseInput;
    const shown: Fields = pressed
      ? { messageId: input.messageId, button: pressed.label }
      : input;
    const { to = input.channel, from } = input;
    const chat: ChatKeyChat = recipient
      ? { id: recipient.id, title: recipient.title, username: recipient.username }
      : describe(key, String(to));
    const { id, expiresAt } = store.ask(keyId, {
      account: source.accountId,
      caller: callerOf(ctx),
      outsideAllowlist: recipient?.outsideAllowlist ?? false,
      operation,
      input,
      messages,
      conversation: callOriginOf(ctx).client?.conversation ?? null,
      chat,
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
      `The owner must approve this write. Do not repeat it: the service sends it after the approval. Wait for the result with approval_key and approvalId ${id}.`,
      403,
      { approvalId: id, expiresAt },
    );
  }

  /** Creates a single approval covering 1..50 messages (same or per-recipient texts) to any resolved recipients. */
  async function askBatch(ctx: RuntimeContext, key: ChatKey | null, rawInput: unknown) {
    const keyId = key?.id ?? OPERATOR_APPROVAL_KEY;
    store.admit(keyId);
    const parsed = telegramInputs.sendMessages.parse(rawInput);
    const normalized = normalizeBatchMessages(parsed);
    const approvalItems: ApprovalRecipient[] = [];
    const resolvedItems: Array<{
      channel: string;
      message: string;
      parseMode?: 'html' | 'markdown';
      replyTo?: number;
      topicId?: number;
      silent: boolean;
      scheduleAt?: string;
      linkPreview: boolean;
    }> = [];
    for (const item of normalized) {
      scheduleSeconds(item.scheduleAt);
      const target = key ? await chatId(key, item.channel) : item.channel;
      const recipient = await source.inspectRecipient(target);
      if (key && recipient.id === SERVICE_CHAT) throw chatClosed();
      const quoted = [item.replyTo, item.topicId].filter(
        (msgId): msgId is number => msgId !== undefined,
      );
      if (quoted.length && source.checkQuoted) {
        await source.checkQuoted(recipient.id, quoted);
      }
      approvalItems.push({
        chat: {
          id: recipient.id,
          title: recipient.title,
          username: recipient.username,
        },
        message: item.message,
        outsideAllowlist: recipient.outsideAllowlist,
      });
      resolvedItems.push({
        channel: recipient.id,
        message: item.message,
        ...(item.parseMode ? { parseMode: item.parseMode } : {}),
        ...(item.replyTo !== undefined ? { replyTo: item.replyTo } : {}),
        ...(item.topicId !== undefined ? { topicId: item.topicId } : {}),
        silent: item.silent,
        ...(item.scheduleAt !== undefined ? { scheduleAt: item.scheduleAt } : {}),
        linkPreview: item.linkPreview,
      });
    }
    const first = approvalItems[0];
    if (!first)
      throw refuse('VALIDATION_ERROR', 'At least one message is required.', 400);
    const storedInput = {
      items: resolvedItems,
      ...(parsed.purpose ? { purpose: parsed.purpose } : {}),
    };
    const extraFields: Array<{ name: string; value: string }> = [];
    if (parsed.purpose) extraFields.push({ name: 'purpose', value: parsed.purpose });
    if (parsed.scheduleAt)
      extraFields.push({ name: 'scheduleAt', value: parsed.scheduleAt });
    if (parsed.silent) extraFields.push({ name: 'silent', value: 'true' });
    if (parsed.parseMode)
      extraFields.push({ name: 'parseMode', value: parsed.parseMode });
    const { id, expiresAt } = store.ask(keyId, {
      account: source.accountId,
      caller: callerOf(ctx),
      outsideAllowlist: approvalItems.some((item) => item.outsideAllowlist),
      items: approvalItems,
      operation: 'sendMessages',
      input: storedInput,
      messages: [],
      conversation: callOriginOf(ctx).client?.conversation ?? null,
      chat: first.chat,
      fields: extraFields,
    });
    return refuse(
      'APPROVAL_REQUIRED',
      `The owner must approve sending ${approvalItems.length} message${approvalItems.length === 1 ? '' : 's'}. Do not repeat this call: the service sends the approved batch itself. Wait for the result with approval_key and approvalId ${id}.`,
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
            if (principal?.kind === 'operator') {
              if (name === 'sendMessages' && !isApprovedCall()) {
                throw await askBatch(ctx, null, ctx.input);
              }
              if (name === 'sendMessage' && !isApprovedCall()) {
                const parsed = telegramInputs.sendMessage.parse(ctx.input);
                const recipient = await source.inspectRecipient(parsed.channel);
                if (recipient.outsideAllowlist) {
                  scheduleSeconds(parsed.scheduleAt);
                  const quoted = [parsed.replyTo, parsed.topicId].filter(
                    (msgId): msgId is number => msgId !== undefined,
                  );
                  if (quoted.length && source.checkQuoted) {
                    await source.checkQuoted(recipient.id, quoted);
                  }
                  const found = operationOf(name);
                  if (found) {
                    throw await askSingle(
                      ctx,
                      null,
                      name,
                      found,
                      { ...fields.parse(ctx.input) },
                      recipient,
                    );
                  }
                }
              }
              return method.handler(ctx);
            }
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
            if (rule.batch) {
              if (!isApprovedCall()) throw await askBatch(ctx, key, ctx.input);
              store.spend(key.id, true);
              return withoutPrivate(await method.handler(ctx));
            }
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
            if (write && !isApprovedCall()) {
              const inspected =
                name === 'sendMessage' && rule.reaches
                  ? await source.inspectRecipient(String(input[rule.reaches]))
                  : undefined;
              if (key.writing === 'ask' || inspected?.outsideAllowlist) {
                throw await askSingle(ctx, key, name, found, input, inspected);
              }
            }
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

/** Makes one allowed call as its caller, with one-time recipient bypass (never mutating replyAllowlist). */
export async function runApproved(
  store: ChatKeyStore,
  id: string,
  call: (
    operation: string,
    ctx: RuntimeContext,
    accountId: string | null,
  ) => Promise<unknown>,
): Promise<Approval> {
  const { approval, input } = store.decide(id, true);
  const ctx: RuntimeContext = {
    params: undefined,
    input,
    source: 'http',
    principal:
      approval.key.id === OPERATOR_APPROVAL_KEY
        ? { kind: 'operator' }
        : { kind: 'chats', keyId: approval.key.id },
  };
  try {
    const result = await approvedCall.run(true, () =>
      withApprovedRecipients(() =>
        call(approval.operation, ctx, approval.account ?? null),
      ),
    );
    return store.finish(id, { state: 'succeeded', code: null, result });
  } catch (error) {
    const { outcome, code } = failureOf(error, 'effect');
    return store.finish(id, {
      state: outcome === 'refused' || outcome === 'failed' ? outcome : 'unknown',
      code,
    });
  }
}
