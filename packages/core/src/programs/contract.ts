import { activityEntry, approval } from '@stitchgram/shared';
import { createContractFactory } from 'stitchkit/contract';
import { liveFeedStream } from 'stitchkit/live';
import { z } from 'zod';

/**
 * What a program that shows an agent's conversation can ask on the local socket. The names belong to
 * StitchMux, which reads every program in the same way: a chat stands in `pageTitle` and its photo in
 * `sitePicture`.
 */
const conversation = z.string().min(1).max(200);
const { id, at, durationMs, operation, outcome, code } = activityEntry.shape;
const agentStep = z.object({
  id,
  at,
  durationMs,
  operation,
  outcome,
  code,
  /** The `purpose` of the call. */
  caption: z.string().nullable(),
  detail: z.string().nullable(),
  pageTitle: z.string().nullable(),
  /** SHA-256 of the photo, for `picture`. */
  sitePicture: z.string().nullable(),
  /** Whether `show` can open the chat in Telegram. */
  showable: z.boolean(),
  /**
   * What the owner said to a write that asked. `outcome` and `code` then tell how the write ended and
   * not the refusal of the first call.
   */
  approval: z
    .object({
      state: z.enum(['waiting', 'allowed', 'denied', 'expired', 'withdrawn']),
      /** When it was decided. A waiting write has none. */
      at: at.optional(),
    })
    .nullable(),
});
export type AgentStep = z.infer<typeof agentStep>;
/** A write that waits for the owner, with everything that the decision needs. */
const agentAsk = z.object({
  id: approval.shape.id,
  request: z.string(),
  site: z.string(),
  /** The account. StitchMux sends it back with the ID. */
  profileId: z.string(),
  /** What the call will do: the text, the messages that it touches and every other field. */
  details: z.array(z.object({ label: z.string(), value: z.string() })),
  /** Whether `decide` can reach the owner on this computer. */
  decidable: z.boolean(),
  /** The owner is asked for Touch ID or the password now. */
  deciding: z.boolean(),
  expiresAt: approval.shape.expiresAt,
});
export type AgentAsk = z.infer<typeof agentAsk>;
const stepsQuery = z.object({ conversation });
const stepsSnapshot = z.object({
  conversation,
  entries: z.array(agentStep),
  asks: z.array(agentAsk),
});
export type StepsSnapshot = z.infer<typeof stepsSnapshot>;
/** The writes of every conversation that wait for the owner, so a list of conversations can mark them. */
const waitingSnapshot = z.object({
  waiting: z.array(agentAsk.pick({ request: true }).extend({ conversation })),
});
export type WaitingSnapshot = z.infer<typeof waitingSnapshot>;
const stepsPageQuery = stepsQuery.extend({
  before: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
const stepsPage = z.object({
  entries: z.array(agentStep),
  nextBefore: z.number().nullable(),
});
const pictureQuery = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const picture = z.object({
  mediaType: z.literal('image/jpeg'),
  base64: z.base64(),
});
const stepQuery = z.object({ id: activityEntry.shape.id });
const askQuery = agentAsk.pick({ id: true, profileId: true });
const decision = askQuery.extend({ allow: z.boolean() });
const asked = z.object({ asked: z.boolean() });
const shown = z.object({ shown: z.boolean() });

const { defineContract } = createContractFactory<'owner'>().configure({
  toolExposure: { default: ['HTTP'] },
});
export const stepsContract = defineContract(
  { prefix: 'activity', scope: 'owner' },
  {
    follow: {
      method: 'GET',
      path: '/follow',
      desc: 'Follow the newest calls of one conversation and its writes that wait for the owner.',
      input: stepsQuery,
      stream: liveFeedStream({
        state: stepsSnapshot,
        change: stepsSnapshot,
        maxFrameBytes: 256 * 1024,
      }),
    },
    waiting: {
      method: 'GET',
      path: '/waiting',
      desc: 'Follow which conversations have a write that waits for the owner.',
      stream: liveFeedStream({
        state: waitingSnapshot,
        change: waitingSnapshot,
        maxFrameBytes: 256 * 1024,
      }),
    },
    list: {
      method: 'POST',
      path: '/list',
      desc: 'Read older calls of one conversation.',
      input: stepsPageQuery,
      output: stepsPage,
    },
    picture: {
      method: 'POST',
      path: '/picture',
      desc: 'Read the photo of a chat by its digest.',
      input: pictureQuery,
      output: picture,
    },
    show: {
      method: 'POST',
      path: '/show',
      desc: 'Open the chat of a call in Telegram.',
      input: stepQuery,
      output: shown,
    },
  },
);
export const asksContract = defineContract(
  { prefix: 'access', scope: 'owner' },
  {
    show: {
      method: 'POST',
      path: '/ask/show',
      desc: 'Open the waiting write in the app.',
      input: askQuery,
      output: shown,
    },
    decide: {
      method: 'POST',
      path: '/ask/decide',
      desc: 'Bring the decision of a person. Before a write is allowed, the app asks the owner for Touch ID or the password, and the call waits for that.',
      input: decision,
      output: asked,
    },
  },
);
