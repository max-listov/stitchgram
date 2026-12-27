import { createContractFactory } from 'stitchkit/contract';
import { unixPeerOf } from 'stitchkit/node';
import { implement } from 'stitchkit/server';
import type { MacosOwnerAsks } from 'stitchkit/service-host/macos';
import { macosOwnerEndpoints } from 'stitchkit/service-host/macos/contract';

const { defineContract } = createContractFactory<'owner'>().configure({
  toolExposure: { default: ['HTTP'] },
});
/** Between the service and the app, on the socket of this user: the app hears a question and brings the answer. */
export const ownerAsksContract = defineContract(
  { prefix: 'ownerAsks', scope: 'owner' },
  macosOwnerEndpoints,
);
/** StitchKit makes sure that the installed app is at the other end. No other program hears or answers a question. */
export const ownerAsksService = (owner: Pick<MacosOwnerAsks, 'asks' | 'answer'>) =>
  implement(ownerAsksContract, {
    asks: (ctx) => owner.asks(unixPeerOf(ctx)),
    answer: (ctx) => owner.answer(unixPeerOf(ctx), ctx.input),
  });
