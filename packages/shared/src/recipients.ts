import { createContractFactory } from 'stitchkit/contract';
import { z } from 'zod';

const person = z.strictObject({
  /** Numeric ID of a person or a bot. */
  id: z.string().regex(/^[1-9][0-9]{0,15}$/),
});
const noted = person.extend({
  /** The owner's own words about this person. Can be empty. */
  note: z.string().trim().max(200),
});
const done = z.object({ ok: z.boolean() });
const { defineContract } = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
});
/**
 * Who can receive direct messages. The operator key is not enough here: every agent can
 * hold it. The service also requires the installed app on the same Mac.
 */
export const recipientsContract = defineContract(
  { prefix: 'recipients', scope: 'account' },
  {
    add: {
      method: 'POST',
      path: '/add',
      desc: 'Installed Mac app only: allow direct messages to one person or bot.',
      input: noted,
      output: done,
      expose: ['HTTP'],
    },
    note: {
      method: 'POST',
      path: '/note',
      desc: 'Installed Mac app only: change the note about a person or bot on the list.',
      input: noted,
      output: done,
      expose: ['HTTP'],
    },
    remove: {
      method: 'POST',
      path: '/remove',
      desc: 'Installed Mac app only: stop direct messages to one person or bot.',
      input: person,
      output: done,
      expose: ['HTTP'],
    },
  },
);
