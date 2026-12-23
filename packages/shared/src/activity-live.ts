import { createContractFactory } from 'stitchkit/contract';
import { liveFeedStream } from 'stitchkit/live';
import { activitySnapshot } from './activity';

export const ACTIVITY_LIVE_ENTRIES = 60;
export const ACTIVITY_LIVE_CHANGES = 20;

const { defineContract } = createContractFactory<'account'>().configure({
  toolExposure: { default: ['HTTP'] },
});
/**
 * Current service state and the newest entries, sent again after each change. It stands apart from
 * the journal reads, because the SDK has only calls with one answer.
 */
export const activityLiveContract = defineContract(
  { prefix: 'activityLive', scope: 'account' },
  {
    watch: {
      method: 'GET',
      path: '/watch',
      desc: 'Operator: follow the service state and the newest recorded operations. No message content.',
      stream: liveFeedStream({
        state: activitySnapshot,
        change: activitySnapshot,
        maxFrameBytes: 512 * 1024,
      }),
    },
  },
);
