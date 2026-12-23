import bigInt from 'big-integer';
import { Api, type TelegramClient } from 'teleproto';
import { definitions, layer, strings } from 'teleproto/tl/generated/schema';
import { registry } from 'teleproto/tl/runtime/Registry';
import {
  type ClassDef,
  decodeDefinition,
  type FieldDef,
} from 'teleproto/tl/runtime/schema';
import type { z } from 'zod';
import { refusal } from '../core/errors';
import { readMethods, writeMethods } from './api-methods';
import { invokeTelegramEffect } from './effect';
import { peer } from './peer';
import { privateFields } from './private-fields';
import { outboundPeer } from './send-policy';
import { openTotal, withoutServiceChat } from './service-chat';

type Resolve = (id: string | number) => Promise<unknown>;

let decoded: Map<string, ClassDef> | undefined;
/** The Telegram schema that the installed library speaks, by full name. */
export function apiDefinitions(): ReadonlyMap<string, ClassDef> {
  decoded ??= new Map(
    Array.from({ length: definitions.length }, (_, index) =>
      decodeDefinition({ definitions, layer, strings }, index),
    ).map((definition) => [definition.fullName, definition]),
  );
  return decoded;
}

const peerTypes = new Set(['InputPeer', 'InputUser', 'InputChannel']);
/** These also have named forms, such as InputNotifyUsers. */
const wrappedPeers = new Set(['InputDialogPeer', 'InputNotifyPeer']);
/** Fields that spend money, act for a business account, share a phone number or attach media past the send operations. */
export const closedFields = new Set([
  'allowPaidStars',
  'allowPaidFloodskip',
  'suggestedPost',
  'paidEnabled',
  'quickReplyShortcut',
  'replyMarkup',
  'richMessage',
  'guardBot',
  'phone',
  'addPhonePrivacyException',
  'media',
  'quoteRich',
]);
const MAX_DEPTH = 6;
const MAX_RESULT = 1_000_000;

const isObject = (
  value: z.core.util.JSONType,
): value is { [key: string]: z.core.util.JSONType } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Telegram documents messages.getHistory and inputReplyToMessage; the library writes GetHistory and InputReplyToMessage. */
const libraryName = (name: string) =>
  name.replace(
    /(^|\.)([a-z])(?=[A-Za-z0-9]*$)/,
    (_match, dot: string, first: string) => dot + first.toUpperCase(),
  );
/** Telegram documents msg_id; the library writes msgId. */
const libraryField = (name: string) =>
  name === '_'
    ? name
    : name.replace(/_([a-z0-9])/g, (_match, next: string) => next.toUpperCase());

/** Builds request fields from JSON. Every name and type is checked against the schema first. */
class ArgumentReader {
  constructor(
    private readonly resolve: Resolve,
    private readonly zeroNumbers: boolean,
  ) {}

  async fields(
    definition: ClassDef,
    given: { [key: string]: z.core.util.JSONType },
    path: string,
    depth = 0,
  ) {
    if (depth > MAX_DEPTH) throw refusal(`${path} is nested too deeply`);
    const input: { [key: string]: z.core.util.JSONType } = {};
    for (const [key, value] of Object.entries(given)) {
      const name = libraryField(key);
      if (Object.hasOwn(input, name)) throw refusal(`${path}.${name} is given twice`);
      input[name] = value;
    }
    const fields = definition.fields.filter((field) => !field.isFlagsIndicator);
    const known = new Set(
      fields
        .map(({ name }) => name)
        .filter((name) => !closedFields.has(name) && name !== 'randomId'),
    );
    for (const name of Object.keys(input))
      if (name !== '_' && !known.has(name))
        throw refusal(
          `${path}.${name} is not an accepted field; ${known.size ? `known: ${[...known].join(', ')}` : 'there are none'}`,
        );
    const values: Record<string, unknown> = {};
    for (const field of fields) {
      const value = input[field.name];
      const at = `${path}.${field.name}`;
      if (value === undefined || value === null) {
        const missing = this.missing(field);
        if (missing === undefined && !field.isFlag && field.name !== 'randomId')
          throw refusal(`${at} is required`);
        if (missing !== undefined) values[field.name] = missing;
      } else if (field.isVector) {
        if (!Array.isArray(value)) throw refusal(`${at} must be a list`);
        const items = [];
        for (const item of value) items.push(await this.value(field, item, at, depth));
        values[field.name] = items;
      } else values[field.name] = await this.value(field, value, at, depth);
    }
    return values;
  }
  /** A read can leave out its cursors. A write has to state every required value. */
  private missing(field: FieldDef): unknown {
    if (field.isFlag) return undefined;
    if (field.name === 'phone') return '';
    if (field.isVector || !field.type) return undefined;
    if (field.name === 'hash' && field.type === 'long') return bigInt.zero;
    if (!this.zeroNumbers) return undefined;
    if (field.type === 'int') return 0;
    if (field.type === 'long') return bigInt.zero;
    if (field.name === 'offsetPeer') return new Api.InputPeerEmpty();
    if (field.name === 'offsetUser') return new Api.InputUserEmpty();
    return undefined;
  }
  private async value(
    field: FieldDef,
    value: z.core.util.JSONType,
    path: string,
    depth: number,
  ): Promise<unknown> {
    const expect = (valid: boolean, what: string) => {
      if (!valid) throw refusal(`${path} must be ${what}`);
      return value;
    };
    const type = field.type ?? '';
    switch (type) {
      case 'true':
      case 'Bool':
        return expect(typeof value === 'boolean', 'true or false');
      case 'int':
      case 'date':
        return expect(
          Number.isInteger(value) && Math.abs(Number(value)) <= 0xffff_ffff,
          'a whole number',
        );
      case 'double':
        return expect(typeof value === 'number', 'a number');
      case 'string':
        return expect(typeof value === 'string', 'text');
      case 'long': {
        const text =
          typeof value === 'number' && Number.isSafeInteger(value)
            ? String(value)
            : value;
        if (typeof text !== 'string' || !/^-?\d{1,20}$/.test(text))
          throw refusal(`${path} must be a whole number, as a string when it is long`);
        return bigInt(text);
      }
      case 'bytes': {
        if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value))
          throw refusal(`${path} must be base64`);
        return Buffer.from(value, 'base64');
      }
    }
    if (peerTypes.has(type) || (wrappedPeers.has(type) && !isObject(value))) {
      // A ready InputPeer would name a recipient that the reply policy has not seen.
      if (typeof value !== 'string' && typeof value !== 'number')
        throw refusal(`${path} must be a name or a numeric ID`);
      return this.resolve(value);
    }
    if (type === 'InputMessage' && Number.isInteger(value))
      return new Api.InputMessageID({ id: Number(value) });
    if (!isObject(value) || typeof value._ !== 'string')
      throw refusal(`${path} must be an object with its ${type} type in _`);
    const name = libraryName(value._);
    const definition = apiDefinitions().get(name);
    const construct = registry.byFullName(name);
    if (!definition || !construct || definition.isFunction || definition.result !== type)
      throw refusal(`${path} accepts only ${type} types`);
    return new construct(await this.fields(definition, value, path, depth + 1));
  }
}

const hiddenKeys = new Set([...privateFields, 'exportedInvite', 'originalArgs']);
/** Telegram's answer without access keys, phone numbers, invite links and the chat with sign-in codes. */
export function apiResult(value: unknown): z.core.util.JSONType {
  const text = JSON.stringify(
    value,
    function (this: unknown, key: string, item: unknown) {
      if (hiddenKeys.has(key)) return undefined;
      if (typeof item === 'bigint') return item.toString();
      if (Array.isArray(item)) return withoutServiceChat(item);
      if (typeof this === 'object' && this !== null) {
        if (
          key === 'link' &&
          'className' in this &&
          this.className === 'ChatInviteExported'
        )
          return undefined;
        if (
          key === 'count' &&
          typeof item === 'number' &&
          'messages' in this &&
          Array.isArray(this.messages)
        )
          return openTotal(item, this.messages);
        // Buffer has its own JSON form, one number for each byte.
        const original: unknown = Reflect.get(this, key);
        if (original instanceof Uint8Array)
          return Buffer.from(original).toString('base64');
      }
      return item;
    },
  );
  if (text === undefined) return null;
  if (text.length > MAX_RESULT) return { tooLarge: true, characters: text.length };
  return JSON.parse(text, (_key, item: unknown) => {
    if (typeof item !== 'object' || item === null || !('className' in item)) return item;
    const { className, ...rest } = item;
    return { _: className, ...rest };
  });
}

const isRequest = (value: object): value is Api.AnyRequest =>
  'classType' in value && value.classType === 'request';

/** Calls one method from the read or the write list. Anything else is refused before Telegram sees it. */
export async function callTelegramApi(
  client: TelegramClient,
  access: 'read' | 'write',
  documented: string,
  params: { [key: string]: z.core.util.JSONType },
): Promise<z.core.util.JSONType> {
  const method = libraryName(documented);
  const write = writeMethods.get(method);
  if (access === 'read' ? !readMethods.has(method) : !write)
    throw refusal(
      access === 'read' && write
        ? `${documented} changes something; use callApi`
        : access === 'write' && readMethods.has(method)
          ? `${documented} only reads; use readApi`
          : `${documented} is not available`,
      403,
    );
  const definition = apiDefinitions().get(method);
  const construct = registry.byFullName(method);
  if (!definition || !construct)
    throw refusal(`${documented} is not in this Telegram schema`, 404);
  const resolve: Resolve = (id) => (write?.addressed ? outboundPeer : peer)(client, id);
  const request = new construct(
    await new ArgumentReader(resolve, access === 'read').fields(
      definition,
      params,
      'params',
    ),
  );
  if (!isRequest(request)) throw refusal(`${documented} is not a method`);
  return apiResult(
    await (write ? invokeTelegramEffect(client, request) : client.invoke(request)),
  );
}
