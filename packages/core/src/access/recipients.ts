import { recipientsContract } from '@stitchgram/shared';
import { AppError, implement } from 'stitchkit/server';
import type { KnownPeer } from '../activity/peers';
import {
  type RecipientList,
  withoutRecipient,
  withRecipient,
} from '../telegram/watch-config';
import { type fromOwnerApp, requireOwnerApp } from './owner-app';

export interface RecipientsSource {
  /** Finds a peer that the account knows. The ID alone does not prove that a person exists. */
  peer(id: string): Promise<KnownPeer | null>;
  list: RecipientList;
  trusted?: typeof fromOwnerApp;
}

export function recipientsService({ peer, list, trusted }: RecipientsSource) {
  return implement(recipientsContract, {
    add: async ({ input, req }) => {
      await requireOwnerApp(req, trusted);
      const found = await peer(input.id);
      if (found?.kind !== 'person' && found?.kind !== 'bot')
        throw new AppError('RECIPIENT_UNKNOWN', {
          message: 'The account does not know this person.',
          status: 404,
        });
      // Read and written without a pause, so two changes cannot overwrite each other.
      list.save(withRecipient(list.load(), { id: Number(input.id), note: input.note }));
      return { ok: true as const };
    },
    note: async ({ input, req }) => {
      await requireOwnerApp(req, trusted);
      const config = list.load();
      if (!config.replyAllowlist.some(({ id }) => String(id) === input.id))
        throw new AppError('RECIPIENT_UNKNOWN', {
          message: 'This person is not on the list.',
          status: 404,
        });
      list.save(withRecipient(config, { id: Number(input.id), note: input.note }));
      return { ok: true as const };
    },
    remove: async ({ input, req }) => {
      await requireOwnerApp(req, trusted);
      list.save(withoutRecipient(list.load(), Number(input.id)));
      return { ok: true as const };
    },
  });
}
