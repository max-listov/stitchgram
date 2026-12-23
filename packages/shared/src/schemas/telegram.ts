import { chatInputs, chatOutputs } from './chats';
import { contentInputs, contentOutputs } from './content';
import { messageInputs, messageOutputs } from './messages';
import { rawInputs, rawOutputs } from './raw';

export { verificationSchema } from './content';
export { messageSchema } from './messages';
export const telegramInputs = {
  ...messageInputs,
  ...chatInputs,
  ...contentInputs,
  ...rawInputs,
};
export const telegramOutputs = {
  ...messageOutputs,
  ...chatOutputs,
  ...contentOutputs,
  ...rawOutputs,
};
