import {
  activityContract,
  activityEntry,
  activityLiveContract,
  activityOverview,
  activitySnapshot,
  approval,
  chatKey,
  keysContract,
  recipientsContract,
  sessionProblem,
  telegramConnection,
  testAdminContract,
  testGrant,
} from '@stitchgram/shared';
import { generateSwiftSDK } from 'stitchkit/server';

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
    },
    // The app uses these types by name.
    schemas: {
      activityEntry,
      activityOverview,
      activitySnapshot,
      approval,
      chatKey,
      sessionProblem,
      telegramConnection,
      testGrant,
    },
    hashable: false,
    ownerCheck: true,
  });
}
