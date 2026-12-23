import type { TelegramClient } from 'teleproto';
import { RPCError } from 'teleproto/errors';
import { notUsable } from '../core/errors';
import { TelegramUnavailableError } from './connection';
import { refuseServiceChat } from './service-chat';

function parseInput(id: unknown): string | number {
  if (typeof id === 'number') return id;
  if (typeof id !== 'string') throw notUsable('PEER_INVALID');
  const trimmed = id.trim();
  if (!trimmed) throw notUsable('PEER_INVALID');
  if (trimmed.startsWith('@')) return trimmed;
  const n = Number(trimmed);
  if (Number.isInteger(n)) return n;
  return trimmed;
}

/** Finds a chat by its ID or name. Every operation that names a chat comes through here. */
export async function peer(client: TelegramClient, id: unknown) {
  const entity = await find(client, id);
  refuseServiceChat(entity);
  return entity;
}

async function find(client: TelegramClient, id: unknown) {
  const input = parseInput(id);
  try {
    return await client.getEntity(input);
  } catch (error) {
    requireAnswer(client, error);
  }
  // The library knows a numeric ID only from a list that has it.
  for await (const _ of client.iterDialogs({})) {
  }
  try {
    return await client.getEntity(input);
  } catch (error) {
    requireAnswer(client, error);
    throw notUsable('PEER_NOT_FOUND', error);
  }
}

/** Signed out (401), asked to wait (420) or without a connection: nobody has said that the chat does not exist. */
function requireAnswer(client: TelegramClient, error: unknown): void {
  if (error instanceof RPCError && (error.code === 401 || error.code === 420))
    throw error;
  if (client.connected === false) throw new TelegramUnavailableError({ cause: error });
}
