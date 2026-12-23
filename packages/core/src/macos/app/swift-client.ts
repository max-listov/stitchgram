import * as shared from "@stitchgram/shared";
import { generateSwiftSDK } from "stitchkit/server";

const { activityContract, activityLive, keysContract, recipientsContract, testAdminContract } = shared;

/** The app's network client, by file name. It is generated at build time, so it cannot drift from the contract. */
export function swiftClient(): Record<string, string> {
	return generateSwiftSDK({
		services: {
			activity: { contract: activityContract, operations: ["list", "access", "peers", "photo"] },
			grants: { contract: testAdminContract, operations: ["issue", "update", "revoke"] },
			keys: { contract: keysContract, operations: ["issue", "update", "revoke", "decide"] },
			recipients: { contract: recipientsContract, operations: ["add", "note", "remove"] },
		},
		schemas: shared,
		events: { activity: activityLive },
		hashable: false,
	});
}
