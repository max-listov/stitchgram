import {
  type BoundedAdmission,
  createApplication,
  createBoundedAdmission,
  defineManagedResource,
  type ManagedResource,
  type ManagedResourceContext,
  managedServerResource,
} from 'stitchkit/application';
import type { ManagedServerHandle } from 'stitchkit/server';
import { waitLane } from './wait-lane';

/** Agents that can wait for a message at the same time. */
const MAX_WAITS = 16;

export interface ManagedClient {
  destroy(): Promise<void>;
}

type Run = <R>(
  work: (signal: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
) => Promise<R>;

/**
 * The SDK owns reconnect; the application owns one client and its consumers.
 * An additional account has no listener: its calls arrive through the main one.
 */
export function createTelegramApplication<T extends ManagedClient>(options: {
  connect(): Promise<T>;
  listen?(client: T, run: Run, wait: Run): ManagedServerHandle<unknown>;
  onFailure?(error: unknown): void;
  resources?(
    client: ManagedResource & { start(): Promise<{ value: T }> },
    operations: ManagedResource,
    run: Run,
  ): ManagedResource[];
}) {
  let client: T | undefined;
  let destroy: (() => Promise<void>) | undefined;
  let interrupted = new AbortController();
  const waits = waitLane(MAX_WAITS);
  const telegram = defineManagedResource({
    id: 'teleproto',
    async start() {
      destroy = undefined;
      client = await options.connect();
      const connected = client;
      let destroying: Promise<void> | undefined;
      destroy = () => (destroying ??= Promise.resolve().then(() => connected.destroy()));
      return { value: client };
    },
    async close() {
      await destroy?.();
    },
    force: () => destroy?.(),
  });
  const work = defineManagedResource({
    id: 'operations',
    dependsOn: [telegram],
    start() {
      interrupted = new AbortController();
      boundary = newBoundary();
      waits.open();
    },
    stopAdmission() {
      admission.stopAdmission();
      waits.close();
    },
    async drain(context: ManagedResourceContext) {
      // The monotonic deadline can be fractional. Keep the timer inside the grace period.
      const timeoutMs =
        context.deadlineAt === undefined
          ? undefined
          : Math.max(0, Math.floor(context.deadlineAt - context.now()));
      const result = await admission.drain({ timeoutMs, signal: context.signal });
      if (!result.drained) throw new Error(`OPERATIONS_NOT_DRAINED: ${result.remaining}`);
    },
    force() {
      interrupted.abort(new Error('APPLICATION_STOPPING'));
      admission.force();
    },
  });
  const run = <R>(operation: (signal: AbortSignal) => Promise<R>, signal?: AbortSignal) =>
    admission.run(
      undefined,
      ({ signal: admittedSignal }) =>
        operation(AbortSignal.any([admittedSignal, interrupted.signal])),
      signal ? { signal } : undefined,
    );
  const resources = options.resources?.(telegram, work, run) ?? [];
  const { listen } = options;
  const http =
    listen &&
    managedServerResource({
      id: 'http',
      dependsOn: [
        telegram,
        work,
        ...resources.filter((resource) => resource.required !== false),
      ],
      server(context) {
        return listen(context.use(telegram), run, waits.run);
      },
    });
  const app = createApplication({
    id: 'telegram-harness',
    resources: [telegram, work, ...resources, ...(http ? [http] : [])],
    shutdown: { gracePeriodMs: 15_000, forceTimeoutMs: 5_000 },
    onResourceFailure: ({ error }) => options.onFailure?.(error),
  });
  function newBoundary() {
    return createBoundedAdmission({
      upstream: app.admission,
      policy: { global: { maxConcurrent: 4 } },
    });
  }
  let boundary = newBoundary();
  const admission: BoundedAdmission = {
    acquire: (key) => boundary.acquire(key),
    run: (key, work, options) => boundary.run(key, work, options),
    stopAdmission: () => boundary.stopAdmission(),
    drain: (options) => boundary.drain(options),
    force: () => boundary.force(),
    getSnapshot: () => boundary.getSnapshot(),
  };
  return { app, admission, run, wait: waits.run };
}
