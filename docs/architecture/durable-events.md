---
title: Durable delivery of incoming Telegram messages
description: Opt in to a directory-backed inbox, receive events over HTTP and acknowledge delivery safely.
status: active
created: 2026-12-12 11:37 +04:00
updated: 2026-12-12 11:44 +04:00
type: architecture
---

# Durable delivery of incoming messages

The service can forward new incoming messages to one HTTP receiver. It saves each accepted event locally before delivery. The receiver must handle repeated attempts with the same delivery key. Recovery begins at local acceptance, so a receiver that needs a complete account history must also reconcile against Telegram.

## Enable delivery

1. Choose a private, absolute inbox directory on the service host. Keep it outside the repository, including through symlinks.
2. Prepare a receiver that implements the [acknowledgement protocol](#acknowledgement-protocol).
3. Put a private `events.json` in the project root. Replace the example path, receiver, time window and limits with values for the installation.

   ```json
   {
     "enabled": true,
     "directory": "/var/lib/example/telegram-events",
     "consumerKey": "example-receiver",
     "wakeOn": "private",
     "until": "2099-01-01T00:00:00+00:00",
     "sink": {
       "url": "http://127.0.0.1:4000/events",
       "idempotent": true,
       "timeoutMs": 10000
     },
     "limits": {
       "maxPendingEntries": 1000,
       "maxEntryBytes": 1048576,
       "maxAttempts": 20,
       "retain": 1000,
       "leaseMs": 300000,
       "pollIntervalMs": 1000,
       "overflow": "refuse-and-degrade"
     }
   }
   ```

4. Restart the single service instance during a quiet period. The service reads this file at startup.
5. Inspect the active window and inbox state with an account profile.

   ```sh
   stitchgram eventsStatus --profile local --json
   ```

The [configuration schema](../../packages/shared/src/schemas/events.ts) requires every field shown above when delivery is enabled. An optional `sink.token` travels as a Bearer token. Keep the file at mode `0600` and never embed credentials in a URL. The receiver can see message contents. Use a trusted endpoint and protect the connection.

An [additional account](several-accounts.md) has its own file, such as `events.work.json`, and its own directory. Its events carry `account`, and their keys begin with its name. Two accounts can give the same number to different private messages.

A missing file or `{"enabled":false}` disables the subscription. Invalid policy or a file read error fails startup. The recipient rules in `watch.json` cannot enable event delivery or select a receiver.

## What the inbox accepts

The same managed teleproto client that serves account operations listens for incoming `NewMessage` events. The filter skips outgoing messages in both modes. The `private` mode accepts private chats only. The `all` mode also includes other incoming chats. Once the deadline passes, new intake stops and pending deliveries continue.

| Field | Meaning |
| --- | --- |
| `identity.source` | `telegram:new-message` |
| `identity.key` | Chat ID and message ID joined by a single colon |
| `entry` | Event kind, chat ID, message ID, private-chat flag, observation time and the serialized Telegram message including entities |

The handler calls `DirectoryInbox.accept` with the source, key and entry. The inbox publishes the JSON entry atomically. An edit does not replace the payload already accepted under that identity. The handler uses no second account connection and starts no external command.

The inbox directory holds pending files, `.inbox-state.json`, bounded receipts and rejected entries. Protect it like the original conversations. StitchKit manages claims, lease renewal, fencing, retries and retention. StitchGram owns filtering and the receiver protocol. The Telegram SDK handles provider update state, including `seq`, `pts` and `qts`.

## Acknowledgement protocol

1. Read the JSON body containing `deliveryKey`, `identity` and `entry`. The `Idempotency-Key` header carries the same delivery key.
2. Atomically deduplicate on that key before applying a side effect. Keep the outcome durable. When the key repeats, reuse the stored outcome.
3. Return a successful JSON response containing exactly `acknowledged: true` and the received delivery key.

   ```json
   {"acknowledged": true, "deliveryKey": "<received key>"}
   ```

The [sender](../../packages/core/src/events/sink.ts) computes the lowercase hexadecimal SHA-256 digest of `JSON.stringify([consumerKey, identity.source, identity.key])`. Changing the consumer key changes the delivery identity. Keep it stable for a given receiver.

Only a valid acknowledgement with the matching key creates a receipt. A timeout, transport failure, invalid response, lost acknowledgement or mismatched key leaves the event unconfirmed. The HTTP client has automatic retries disabled. The inbox applies backoff and retries the same key.

### Failure and recovery

| Condition | Result |
| --- | --- |
| Lease expires | The former owner cannot record a receipt. An active handler renews its lease while delivering. |
| Process restarts | Pending entries, receipts and rejections survive in the configured directory. |
| Attempts reach the limit | The inbox rejects the event and records the reason. Delivery remains unconfirmed. |
| A receipt ages out | The event can be delivered again. The receiver must retain its own keys for the full replay window. |
| Capacity is exhausted | No new entry is created. Intake reports degraded health, logs the reason and increments `acceptFailures`. The API and pending deliveries continue. |

This is at-least-once delivery with a finite attempt budget. A refusal before acceptance leaves a gap that requires checking provider history. The service does not automatically scan history to fill gaps.

## Observe and stop

The account scope protects both event controls over HTTP, CLI and MCP. Status reports whether delivery is enabled, whether the window is open, the current process's acceptance failure count and bounded inbox state. It omits the receiver URL and token. Check operational logs for failures before the last restart.

To deliver **due** events now, run the following command. It can cause real receiver actions.

```sh
stitchgram eventsFlush --profile local --json
```

The result reports the number handled. A disabled inbox refuses a flush with `EVENTS_DISABLED` (HTTP 409, non-retryable). An enabled inbox without an active handle reports `EVENTS_NOT_READY`. Neither command creates a subscription.

Shutdown removes the SDK listener, stops admission and lets active deliveries drain through the shared operation runner. Forced shutdown cancels cooperative HTTP waits. Unfinished deliveries receive no receipt. The shared client has a single cleanup operation for graceful and forced shutdown.

## Check the guarantees

The [event tests](../../packages/core/src/events/resource.test.ts) use a directory inbox and loopback HTTP without a live Telegram connection. They cover persistence before delivery, duplicates, restart, expired claims, lost acknowledgements, competing owners, lease renewal, capacity, the intake window and rejection of internal storage.

```sh
bun run check
bun run test
bun run --cwd packages/core check:install
bun run --cwd packages/core check:transports
```
