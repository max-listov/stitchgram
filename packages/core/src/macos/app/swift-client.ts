import {
  activityContract,
  activityEntry,
  activityLiveContract,
  activityOverview,
  activitySnapshot,
  approval,
  chatKey,
  chatKeyChat,
  keysContract,
  recipientsContract,
  sessionProblem,
  telegramConnection,
  testAdminContract,
  testGrant,
  windowContract,
  windowPlace,
} from '@stitchgram/shared';
import { generateSwiftSDK } from 'stitchkit/server';
import { ownerAsksContract } from '../../access/owner-asks';

/** The app's network client, by file name. It is generated at build time, so it cannot drift from the contract. */
export function swiftClient(): Record<string, string> {
  return generateSwiftSDK({
    services: {
      activity: {
        contract: activityContract,
        operations: ['list', 'access', 'peers', 'photo'],
      },
      live: { contract: activityLiveContract },
      grants: { contract: testAdminContract, operations: ['issue', 'update', 'revoke'] },
      keys: {
        contract: keysContract,
        operations: ['issue', 'update', 'revoke', 'decide'],
      },
      recipients: { contract: recipientsContract, operations: ['add', 'note', 'remove'] },
      owner: { contract: ownerAsksContract },
      window: { contract: windowContract, operations: ['asks', 'tell'] },
    },
    // The app uses these types by name.
    schemas: {
      activityEntry,
      activityOverview,
      activitySnapshot,
      approval,
      chatKey,
      chatKeyChat,
      sessionProblem,
      telegramConnection,
      testGrant,
      windowPlace,
    },
    ownerCheck: true,
    // A question to the owner comes on the socket of the service on this Mac.
    unixSocket: true,
  });
}
