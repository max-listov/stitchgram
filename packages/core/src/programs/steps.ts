import {
  ACTIVITY_LIVE_ENTRIES,
  type ActivityEntry,
  type Approval,
} from '@stitchgram/shared';
import { AppError } from 'stitchkit/contract';
import { createLiveFeed } from 'stitchkit/live';
import { unixPeerOf } from 'stitchkit/node';
import { implement, type ServiceDef } from 'stitchkit/server';
import type { MacosOwnerAsks } from 'stitchkit/service-host/macos';
import type { ActivityStore } from '../activity/store';
import { askOf } from './asks';
import { chatLink } from './chat-link';
import {
  type AgentStep,
  asksContract,
  type StepsSnapshot,
  stepsContract,
  type WaitingSnapshot,
} from './contract';
import type { OutsideDecision } from './decide';
import { chatPictures } from './pictures';

/** A burst of calls becomes one item. */
const SETTLE_MS = 80;
/** A request can expire without a call. */
const REFRESH_MS = 5_000;
/** Older steps wait this long for the photos of their chats. */
const PICTURES_MS = 2_000;
/** The target of any other service is not a chat. */
const withChat: readonly string[] = ['account', 'test', 'testAdmin', 'recipients'];

export interface StepsSource {
  store: Pick<ActivityStore, 'list' | 'get' | 'asked' | 'listen'>;
  owner: Pick<MacosOwnerAsks, 'isAsking' | 'onChange'>;
  approvals(): Approval[];
  /** The account that an approval targets. */
  accountOf(approval: Approval): string | null;
  /** The chat behind a name in the journal of one account. */
  chat(
    account: string,
    target: string,
  ): { id: string; username: string | null; photo(): Promise<string | null> } | null;
  /** Null where nothing can be shown, such as on a server. */
  desktop: {
    openLink(url: string): Promise<boolean>;
    /** Opens a waiting write in the app. */
    openRequest(id: string): Promise<boolean>;
    /** Takes the decision of a person. False: the owner could not be asked. */
    decide(decision: OutsideDecision): Promise<boolean>;
  } | null;
}

/** Tells each reader only that something changed. The reader gets its own state, and only when that is a new one. */
function changesFeed<State>(nothing: State) {
  const feed = createLiveFeed<State, State>({
    state: () => nothing,
    key: () => 'snapshot',
  });
  return {
    get readers() {
      return feed.readers;
    },
    changed: () => feed.publish(nothing),
    close: () => feed.close(),
    open(read: () => State) {
      let sent = '';
      const next = () => {
        const state = read();
        const text = JSON.stringify(state);
        const changed = text !== sent;
        sent = text;
        return { state, changed };
      };
      return feed.open({
        state: () => next().state,
        change() {
          const { state, changed } = next();
          return changed ? state : undefined;
        },
      });
    },
  };
}

/** Tells a program such as StitchMux what one conversation of an agent does in Telegram. */
export function agentSteps(source: StepsSource) {
  const steps = changesFeed<StepsSnapshot>({ conversation: '', entries: [], asks: [] });
  const waiting = changesFeed<WaitingSnapshot>({ waiting: [] });
  let settle: ReturnType<typeof setTimeout> | undefined;
  function push() {
    if (steps.readers + waiting.readers === 0) return;
    settle ??= setTimeout(() => {
      settle = undefined;
      steps.changed();
      waiting.changed();
    }, SETTLE_MS);
  }
  const pictures = chatPictures(push);
  const unlisten = [source.store.listen(push), source.owner.onChange(push)];
  const refresh = setInterval(push, REFRESH_MS);
  refresh.unref();

  function placeOf({ service, account, target }: ActivityEntry) {
    if (!account || !target || !withChat.includes(service)) return null;
    const chat = source.chat(account, target);
    return {
      link: chatLink(chat?.id ?? target, chat?.username ?? null),
      picture: chat && pictures.digest(`${account} ${chat.id}`, chat.photo),
    };
  }
  function stepOf(entry: ActivityEntry): AgentStep {
    const { id, at, durationMs, operation } = entry;
    const place = placeOf(entry);
    const asked = source.store.asked(id);
    const { outcome, code } = asked ?? entry;
    return {
      id,
      at,
      durationMs,
      operation,
      outcome,
      code,
      caption: entry.purpose ?? null,
      detail: entry.action,
      pageTitle: entry.targetTitle ?? entry.target,
      sitePicture: place?.picture ?? null,
      showable: !!source.desktop && !!place?.link,
      approval: asked && { state: asked.state, at: asked.at ?? undefined },
    };
  }
  const read = (conversation: string, limit: number, before?: number) =>
    source.store.list({
      conversation,
      limit,
      before,
      changesOnly: false,
      problemsOnly: false,
    });
  const asks = () =>
    source.approvals().flatMap((one) => {
      const account = source.accountOf(one);
      if (!account) return [];
      const ask = askOf(one, account, {
        decidable: source.desktop !== null,
        deciding: source.owner.isAsking(one.id),
      });
      return [{ conversation: one.conversation, ask }];
    });
  const snapshot = (conversation: string): StepsSnapshot => ({
    conversation,
    entries: read(conversation, ACTIVITY_LIVE_ENTRIES).entries.map(stepOf),
    asks: asks().flatMap((one) => (one.conversation === conversation ? [one.ask] : [])),
  });
  const waitingNow = (): WaitingSnapshot => ({
    waiting: asks().flatMap(({ conversation, ask: { request } }) =>
      conversation ? [{ conversation, request }] : [],
    ),
  });
  const waits = (id: string) => source.approvals().find((one) => one.id === id);
  const services: ServiceDef[] = [
    implement(stepsContract, {
      follow: ({ input }) => steps.open(() => snapshot(input.conversation)),
      waiting: () => waiting.open(waitingNow),
      async list({ input: { conversation, limit, before } }) {
        const page = read(conversation, limit, before);
        page.entries.forEach(stepOf);
        await Promise.race([pictures.settled(), Bun.sleep(PICTURES_MS)]);
        return { entries: page.entries.map(stepOf), nextBefore: page.nextBefore };
      },
      picture({ input }) {
        const base64 = pictures.image(input.sha256);
        if (!base64)
          throw new AppError('PICTURE_NOT_FOUND', {
            message: 'There is no such picture.',
            status: 404,
          });
        return { mediaType: 'image/jpeg' as const, base64 };
      },
      async show({ input }) {
        const entry = source.store.get(input.id);
        const link = entry && placeOf(entry)?.link;
        return { shown: !!link && !!(await source.desktop?.openLink(link)) };
      },
    }),
    implement(asksContract, {
      async show({ input }) {
        return {
          shown: !!waits(input.id) && !!(await source.desktop?.openRequest(input.id)),
        };
      },
      async decide(ctx) {
        const { id, allow } = ctx.input;
        const request = waits(id);
        if (!request || !source.desktop) return { asked: false };
        const peer = unixPeerOf(ctx);
        const by = peer
          ? { pid: peer.pid, command: peer.name ?? 'unknown', cwd: null }
          : null;
        return {
          asked: await source.desktop.decide({ request, allow, by, signal: ctx.signal }),
        };
      },
    }),
  ];
  return {
    services,
    close() {
      for (const stop of unlisten) stop();
      clearInterval(refresh);
      clearTimeout(settle);
      steps.close();
      waiting.close();
    },
  };
}
