# @stitchgram/sdk

Typed TypeScript clients for a running [StitchGram](https://github.com/max-listov/stitchgram) service: read chats, send messages and test bots through one Telegram account that stays on your own computer.

[Install it](https://github.com/max-listov/stitchgram/blob/main/docs/architecture/sdk.md#install) with its two peers, `stitchkit` and `zod`.

```ts
import { createStitchGramKeyClient } from "@stitchgram/sdk";

const { account } = createStitchGramKeyClient({ baseUrl: "http://127.0.0.1:3033", token });
const { messages } = await account.iterMessages({ channel: "@telegram", limit: 20 });
```

| Client | Credential |
| --- | --- |
| `createStitchGramKeyClient` | A key for chosen chats. Give this one to an agent |
| `createStitchGramClient` | The owner key, which opens the whole account |
| `createStitchGramTestClient` | A key for one bot |

The package needs Node or Bun, and it also works in a browser bundle. Keep the owner key out of browser code. It never opens a Telegram session itself.

[Install the service](https://github.com/max-listov/stitchgram#readme) · [SDK guide](https://github.com/max-listov/stitchgram/blob/main/docs/architecture/sdk.md) · [Keys for chosen chats](https://github.com/max-listov/stitchgram/blob/main/docs/architecture/chat-keys.md)
