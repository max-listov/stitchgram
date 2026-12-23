import { createContractFactory } from 'stitchkit/contract';
import { chatEndpoints } from './contract/chats';
import { contentEndpoints } from './contract/content';
import { messageEndpoints } from './contract/messages';
import { rawEndpoints } from './contract/raw';

const { defineContract } = createContractFactory<'telegram'>().configure({
  toolExposure: { default: ['HTTP'] },
});
export const telegramContract = defineContract(
  { prefix: '', scope: 'telegram' },
  { ...messageEndpoints, ...chatEndpoints, ...contentEndpoints, ...rawEndpoints },
);
export type TelegramOperation = keyof typeof telegramContract.endpoints;
