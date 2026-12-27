import {
  createJsonPostClients,
  type JsonPostAdapter,
  type JsonPostClients,
} from 'stitchkit/http';
import { activityContract } from './activity';
import { telegramContract } from './contract';
import { chatKeyOperations, keyContract, keysContract } from './keys';
import {
  clientConfig,
  failure,
  rejectedFields,
  type StitchGramCaller,
  type StitchGramClientOptions,
  StitchGramError,
  type StitchGramErrorDetails,
  type StitchGramRequestOptions,
} from './sdk-transport';
import { testAdminContract, testRunnerContract } from './testing';

export type {
  StitchGramCaller,
  StitchGramClientOptions,
  StitchGramErrorDetails,
  StitchGramRequestOptions,
};
export { StitchGramError, telegramContract };

const operator: {
  account: typeof telegramContract;
  testAdmin: typeof testAdminContract;
  keys: typeof keysContract;
  key: typeof keyContract;
  activity: typeof activityContract;
} = {
  account: telegramContract,
  testAdmin: testAdminContract,
  keys: keysContract,
  key: keyContract,
  activity: activityContract,
};
const holder: { account: typeof chatKeyOperations; key: typeof keyContract } = {
  account: chatKeyOperations,
  key: keyContract,
};
const runner: { test: typeof testRunnerContract } = { test: testRunnerContract };

// Named registries keep the declarations independent of the size of each schema.
export type StitchGramClient = Readonly<JsonPostClients<typeof operator>>;
export type StitchGramKeyClient = Readonly<JsonPostClients<typeof holder>>;
export type StitchGramTestClient = Readonly<JsonPostClients<typeof runner>>;

// Validate and apply defaults before sending. Only an admitted call reaches the transport.
const checked: JsonPostAdapter<
  typeof operator & typeof runner & Pick<typeof holder, 'key'>
> = async (op) => {
  const parsed = await op.prepare();
  if (!parsed.success)
    throw new StitchGramError('input', undefined, undefined, {
      fields: rejectedFields(parsed.error),
    });
  try {
    return await parsed.call();
  } catch (error) {
    throw failure(error, op.options.signal);
  }
};

/** Use an operator credential only in a trusted process. */
export function createStitchGramClient(
  options: StitchGramClientOptions,
): StitchGramClient {
  return createJsonPostClients(
    operator,
    clientConfig(options, 'account'),
    { account: {}, telegram: {} },
    checked,
  );
}

/** For a program that holds a key for chosen chats. Operations that are closed to such keys are absent. */
export function createStitchGramKeyClient(
  options: StitchGramClientOptions,
): StitchGramKeyClient {
  return createJsonPostClients(
    holder,
    clientConfig(options, 'chats'),
    { telegram: {} },
    checked,
  );
}

/** A scoped runner has no operator operations or fallback credential. */
export function createStitchGramTestClient(
  options: StitchGramClientOptions,
): StitchGramTestClient {
  return createJsonPostClients(
    runner,
    clientConfig(options, 'test'),
    { test: {} },
    checked,
  );
}
