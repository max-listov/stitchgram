import {
  type ActivityEntry,
  keyContract,
  keysContract,
  recipientsContract,
  telegramContract,
  testAdminContract,
  testRunnerContract,
} from '@stitchgram/shared';
import { AppError } from 'stitchkit/contract';
import { z } from 'zod';
import { journalAction, journalTarget } from './names';
import type { ActivityFinish } from './store';

type Subject = Pick<
  ActivityEntry,
  | 'service'
  | 'operation'
  | 'action'
  | 'kind'
  | 'target'
  | 'targetTitle'
  | 'items'
  | 'purpose'
>;

const peer = z.union([z.string(), z.number()]).transform(String);
/**
 * The only input fields that can enter the journal. Text, captions and paths stay out. `purpose` is written for it. A refused call was never
 * validated, so a peer and an action pass through `names.ts` first.
 */
const described = z.object({
  channel: peer.optional().catch(undefined),
  to: peer.optional().catch(undefined),
  peer: peer.optional().catch(undefined),
  botUsername: z.string().optional().catch(undefined),
  id: z.string().optional().catch(undefined),
  title: z.string().max(200).optional().catch(undefined),
  messageIds: z.array(z.unknown()).optional().catch(undefined),
  files: z.array(z.unknown()).optional().catch(undefined),
  channels: z.array(peer).optional().catch(undefined),
  items: z
    .array(z.object({ channel: peer.optional().catch(undefined) }))
    .optional()
    .catch(undefined),
  action: z.object({ operation: z.string() }).optional().catch(undefined),
  method: z.string().optional().catch(undefined),
  purpose: z.string().trim().min(1).max(160).optional().catch(undefined),
  params: z
    .object({
      peer: peer.optional().catch(undefined),
      channel: peer.optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});
/** setMember names what happens to the person. */
const memberAction = z.object({ user: z.unknown(), action: z.string() });
const accessChanges = new Set(['issue', 'update', 'revoke', 'decide', 'withdraw']);
const writes = new Set(['send', 'click', 'upload']);

function accountKind(operation: string): ActivityEntry['kind'] {
  const endpoint = Object.entries(telegramContract.endpoints).find(
    ([key]) => key === operation,
  )?.[1];
  if (!endpoint) throw new Error(`Unknown account operation: ${operation}`);
  if (endpoint.meta.externalEffect) return 'effect';
  return endpoint.tool.annotations.readOnlyHint ? 'read' : 'local';
}

export function describeCall(
  serviceName: string,
  operation: string,
  raw: unknown,
): Subject {
  const input = described.safeParse(raw).data ?? {};
  const batchCount = input.items?.length ?? input.channels?.length;
  const items = batchCount ?? input.messageIds?.length ?? input.files?.length ?? null;
  if (serviceName === testRunnerContract.meta.prefix) {
    const action = journalAction(input.action?.operation);
    return {
      service: 'test',
      operation,
      action,
      kind: operation === 'run' && action && writes.has(action) ? 'effect' : 'read',
      target: null,
      targetTitle: null,
      items: null,
      purpose: null,
    };
  }
  if (serviceName === testAdminContract.meta.prefix)
    return {
      service: 'testAdmin',
      operation,
      action: null,
      kind: accessChanges.has(operation) ? 'access' : 'read',
      target: journalTarget(input.botUsername ?? input.peer ?? input.id),
      targetTitle: null,
      items: null,
      purpose: null,
    };
  if (serviceName === recipientsContract.meta.prefix)
    return {
      service: 'recipients',
      operation,
      action: null,
      kind: 'access',
      target: journalTarget(input.id),
      targetTitle: null,
      items: null,
      purpose: null,
    };
  if (serviceName === keysContract.meta.prefix || serviceName === keyContract.meta.prefix)
    return {
      service: serviceName === keysContract.meta.prefix ? 'keys' : 'key',
      operation,
      action: null,
      kind: accessChanges.has(operation) ? 'access' : 'read',
      // These name a waiting write by its number, which is no chat and no key.
      target:
        operation === 'decide' || operation === 'approval' || operation === 'withdraw'
          ? null
          : journalTarget(input.id),
      targetTitle: null,
      items: null,
      purpose: null,
    };
  const singleBatchTarget =
    operation === 'sendMessages' && batchCount === 1
      ? (input.channels?.[0] ?? input.items?.[0]?.channel)
      : undefined;
  return {
    service: 'account',
    operation,
    action: journalAction(input.method ?? memberAction.safeParse(raw).data?.action),
    kind: accountKind(operation),
    target: journalTarget(
      input.to ??
        input.channel ??
        singleBatchTarget ??
        input.params?.peer ??
        input.params?.channel,
    ),
    // Nothing else tells which chat was made, or how many chats a batch targets.
    targetTitle:
      operation === 'createChat'
        ? (input.title ?? null)
        : operation === 'sendMessages' && batchCount && batchCount > 1
          ? `${batchCount} chats`
          : null,
    items,
    purpose: input.purpose ?? null,
  };
}

const unconfirmed = new Set([
  'TELEGRAM_WRITE_OUTCOME_UNKNOWN',
  'REQUEST_TIMEOUT',
  'REQUEST_ABORTED',
]);

/** An interrupted write stays unknown: Telegram may have accepted it. */
export function failureOf(error: unknown, kind: ActivityEntry['kind']): ActivityFinish {
  if (!AppError.is(error))
    return { outcome: kind === 'effect' ? 'unknown' : 'failed', code: 'INTERNAL_ERROR' };
  if (kind === 'effect' && unconfirmed.has(error.code))
    return { outcome: 'unknown', code: error.code };
  const refused = error.status < 500 && error.status !== 408 && error.status !== 499;
  return {
    outcome: refused || error.status === 503 ? 'refused' : 'failed',
    code: error.code,
    request:
      error.code === 'APPROVAL_REQUIRED'
        ? asksOwner.safeParse(error.details).data?.approvalId
        : undefined,
  };
}
const asksOwner = z.object({ approvalId: z.string() });

const reported = z.object({
  outcome: z.enum(['succeeded', 'refused', 'unknown', 'running']),
  code: z.string().optional(),
});
/** A scoped action reports its own outcome in a successful response. */
export function resultOf(
  service: ActivityEntry['service'],
  operation: string,
  value: unknown,
): ActivityFinish {
  const own =
    service === 'test' && operation === 'run'
      ? reported.safeParse(value).data
      : undefined;
  return { outcome: own?.outcome ?? 'succeeded', code: own?.code ?? null };
}
