import type { ServerWebSocket, WebSocketHandler } from "bun";
import { type ActivitySnapshot, activityLive } from "@stitchgram/shared";
import { serveSnapshot } from "stitchkit/realtime";
import type { RawRoute } from "stitchkit/server";
import { createLogger } from "../core/logger";
import { safeCause } from "../core/safe-cause";

const log = createLogger("stitchgram:activity-feed");
/** A burst of calls becomes one frame. */
const SETTLE_MS = 80;
/** The Telegram connection has no single change event, so state is refreshed on this interval. */
const REFRESH_MS = 5_000;

interface Peer {
	readonly closed: AbortController;
	push?: () => void;
	drained?: () => void;
}

export function activityFeed(source: {
	authorize(request: Request): boolean;
	snapshot(): ActivitySnapshot;
	listen(listener: () => void): () => void;
	/** Returns a value that changes with the state shown next to the entries. */
	state(): string;
}) {
	const peers = new Map<ServerWebSocket<unknown>, Peer>();
	let settle: ReturnType<typeof setTimeout> | undefined;
	let refresh: ReturnType<typeof setInterval> | undefined;
	let unlisten: (() => void) | undefined;
	let state = "";

	function push() {
		settle ??= setTimeout(() => {
			settle = undefined;
			for (const peer of peers.values()) peer.push?.();
		}, SETTLE_MS);
	}
	function attach() {
		unlisten ??= source.listen(push);
		state = source.state();
		refresh ??= setInterval(() => {
			const next = source.state();
			if (next === state) return;
			state = next;
			push();
		}, REFRESH_MS);
	}
	function detach() {
		unlisten?.();
		unlisten = undefined;
		clearInterval(refresh);
		refresh = undefined;
		clearTimeout(settle);
		settle = undefined;
	}
	function remove(socket: ServerWebSocket<unknown>) {
		const peer = peers.get(socket);
		if (!peer) return;
		peers.delete(socket);
		peer.closed.abort();
		peer.drained?.();
		if (peers.size === 0) detach();
	}

	const websocket: WebSocketHandler<unknown> = {
		maxPayloadLength: 1024,
		open(socket) {
			const peer: Peer = { closed: new AbortController() };
			peers.set(socket, peer);
			attach();
			void serveSnapshot(activityLive, {
				signal: peer.closed.signal,
				read: source.snapshot,
				listen(changed) {
					peer.push = () => changed(source.snapshot());
					return () => {
						peer.push = undefined;
					};
				},
				async send(frame) {
					if (socket.send(frame) === 0) throw new Error("Activity frame was dropped");
					if (socket.getBufferedAmount() > 0 && !peer.closed.signal.aborted)
						await new Promise<void>((resolve) => {
							peer.drained = resolve;
						});
				},
			}).catch((error: unknown) => {
				if (!peers.has(socket)) return;
				log.warn("activity feed stopped", { cause: safeCause(error) });
				remove(socket);
				socket.close(1011, "Activity unavailable");
			});
		},
		message() {},
		drain(socket) {
			peers.get(socket)?.drained?.();
		},
		close: remove,
	};
	const route: RawRoute = {
		method: "GET",
		path: activityLive.path,
		handler(request, { server }) {
			if (!source.authorize(request))
				return Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 });
			if (!server?.upgrade(request, { data: undefined }))
				return Response.json({ error: { code: "UPGRADE_REQUIRED" } }, { status: 426 });
			// Bun owns the connection after a successful upgrade.
			return new Response(null);
		},
	};
	return {
		route,
		websocket,
		close() {
			for (const socket of [...peers.keys()]) {
				remove(socket);
				socket.close(1001, "Service is stopping");
			}
		},
	};
}
