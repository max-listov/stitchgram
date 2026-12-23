import { expect, test } from "bun:test";
import bigInt from "big-integer";
import { Api } from "teleproto";
import type { Entity, EntityLike } from "teleproto/define";
import { serializeMessage } from "./telegram";

test("SDK message serializes original text and entities instead of Markdown", () => {
	const message = new Api.Message({
		id: 12,
		date: 1_700_000_000,
		peerId: new Api.PeerUser({ userId: bigInt(123) }),
		message: "Bold text",
		entities: [new Api.MessageEntityBold({ offset: 0, length: 4 })],
		views: 500,
	});
	const record = serializeMessage(message);
	expect(record.text).toBe("Bold text");
	expect(record.raw.message).toBe("Bold text");
	expect(record.raw.entities).toMatchObject([{ offset: 0, length: 4 }]);
	expect(record.raw.views).toBe(500);
});

test("voice document uses original size, audio MIME and duration", () => {
	const message = new Api.Message({
		id: 13,
		date: 1_700_000_000,
		peerId: new Api.PeerUser({ userId: bigInt(123) }),
		message: "",
		media: new Api.MessageMediaDocument({
			document: new Api.Document({
				id: bigInt(1),
				accessHash: bigInt(2),
				fileReference: Buffer.alloc(0),
				date: 1_700_000_000,
				mimeType: "audio/ogg",
				size: bigInt(44),
				dcId: 2,
				attributes: [
					new Api.DocumentAttributeAudio({ voice: true, duration: 10 }),
				],
			}),
		}),
	});
	expect(serializeMessage(message).media).toEqual({
		kind: "voice",
		mime: "audio/ogg",
		extension: "ogg",
		expectedBytes: "44",
		duration: 10,
	});
});

test("SDK history resumes below its cursor without maxId moving it back to snapshot head", async () => {
	const { spyOn } = await import("bun:test");
	const { TelegramClient } = await import("teleproto");
	const { StringSession } = await import("teleproto/sessions");
	const { telegramSource } = await import("./telegram");
	const entity = new Api.User({ id: bigInt(123), self: true });
	class FixtureClient extends TelegramClient {
		override getEntity(input: EntityLike): Promise<Entity>;
		override getEntity(input: EntityLike[]): Promise<Entity[]>;
		override async getEntity(
			input: EntityLike | EntityLike[],
		): Promise<Entity | Entity[]> {
			return Array.isArray(input) ? input.map(() => entity) : entity;
		}
	}
	const client = new FixtureClient(new StringSession(""), 1, "fixture", {});
	const input = new Api.InputPeerUser({
		userId: bigInt(123),
		accessHash: bigInt(1),
	});
	const peer = spyOn(client, "getInputEntity").mockResolvedValue(input);
	const observed: number[] = [];
	const invoke = spyOn(client, "invoke").mockImplementation(async (request) => {
		if (!(request instanceof Api.messages.GetHistory))
			throw new Error("Unexpected request");
		observed.push(request.offsetId);
		return new Api.messages.Messages({
			topics: [],
			messages: [
				new Api.Message({
					id: request.offsetId - 1,
					date: 1700000000,
					peerId: new Api.PeerUser({ userId: bigInt(123) }),
					message: "fixture",
				}),
			],
			chats: [],
			users: [entity],
		});
	});
	try {
		const source = await telegramSource(client, "me");
		expect((await source.page(90, 1, 100)).messages.map((m) => m.id)).toEqual([
			89,
		]);
		expect((await source.page(89, 1, 100)).messages.map((m) => m.id)).toEqual([
			88,
		]);
		expect((await source.page(0, 1, 100)).messages.map((m) => m.id)).toEqual([
			100,
		]);
		expect(observed).toEqual([90, 89, 101]);
	} finally {
		peer.mockRestore();
		invoke.mockRestore();
		await client.destroy();
	}
});

test("highest resolution photo may be smaller in bytes than an intermediate thumbnail", () => {
	const photo = new Api.Photo({
		id: bigInt(1),
		accessHash: bigInt(2),
		fileReference: Buffer.alloc(0),
		date: 1700000000,
		dcId: 2,
		sizes: [
			new Api.PhotoSize({ type: "x", w: 800, h: 800, size: 90000 }),
			new Api.PhotoSizeProgressive({
				type: "y",
				w: 1000,
				h: 1000,
				sizes: [10000, 60000],
			}),
		],
	});
	const message = new Api.Message({
		id: 14,
		date: 1700000000,
		peerId: new Api.PeerUser({ userId: bigInt(123) }),
		message: "fixture",
		media: new Api.MessageMediaPhoto({ photo }),
	});
	expect(serializeMessage(message).media?.expectedBytes).toBe("60000");
});

test("photo original download explicitly requests the same progressive size used by metadata", async () => {
	const { spyOn } = await import("bun:test");
	const { TelegramClient } = await import("teleproto");
	const { StringSession } = await import("teleproto/sessions");
	const { TotalList } = await import("teleproto/Helpers");
	const { telegramSource } = await import("./telegram");
	const entity = new Api.User({ id: bigInt(123), self: true });
	class FixtureClient extends TelegramClient {
		override getEntity(input: EntityLike): Promise<Entity>;
		override getEntity(input: EntityLike[]): Promise<Entity[]>;
		override async getEntity(
			input: EntityLike | EntityLike[],
		): Promise<Entity | Entity[]> {
			return Array.isArray(input) ? input.map(() => entity) : entity;
		}
	}
	const client = new FixtureClient(new StringSession(""), 1, "fixture", {});
	const peer = spyOn(client, "getInputEntity").mockResolvedValue(
		new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) }),
	);
	const photo = new Api.Photo({
		id: bigInt(1),
		accessHash: bigInt(2),
		fileReference: Buffer.alloc(0),
		date: 1700000000,
		dcId: 2,
		sizes: [
			new Api.PhotoSize({ type: "x", w: 800, h: 800, size: 90000 }),
			new Api.PhotoSizeProgressive({
				type: "y",
				w: 1000,
				h: 1000,
				sizes: [10000, 60000],
			}),
		],
	});
	const message = new Api.Message({
		id: 14,
		date: 1700000000,
		peerId: new Api.PeerUser({ userId: bigInt(123) }),
		message: "fixture",
		media: new Api.MessageMediaPhoto({ photo }),
	});
	const found = new TotalList<Api.Message>();
	found.push(message);
	const read = spyOn(client, "getMessages").mockResolvedValue(found);
	const file = spyOn(client, "downloadFile").mockResolvedValue(
		"/fixture/original.jpg",
	);
	const media = spyOn(client, "downloadMedia").mockRejectedValue(
		new Error("Implicit photo selection is forbidden"),
	);
	try {
		const source = await telegramSource(client, "me");
		await source.download(14, "/fixture/original.jpg");
		const call = file.mock.calls.at(0);
		expect(call?.[0]).toBeInstanceOf(Api.InputPhotoFileLocation);
		if (!(call?.[0] instanceof Api.InputPhotoFileLocation))
			throw new Error("Missing photo location");
		expect(call[0].thumbSize).toBe("y");
		expect(call[1]?.fileSize?.toString()).toBe("60000");
		expect(media.mock.calls).toHaveLength(0);
		const document = new Api.Document({
			id: bigInt(3),
			accessHash: bigInt(4),
			fileReference: Buffer.alloc(0),
			date: 1700000000,
			mimeType: "video/mp4",
			size: bigInt(200000),
			dcId: 2,
			attributes: [
				new Api.DocumentAttributeVideo({ duration: 10, w: 1000, h: 1000 }),
			],
		});
		const webpageMessage = new Api.Message({
			id: 15,
			date: 1700000000,
			peerId: new Api.PeerUser({ userId: bigInt(123) }),
			message: "fixture",
			media: new Api.MessageMediaWebPage({
				webpage: new Api.WebPage({
					id: bigInt(5),
					url: "https://example.com/video",
					displayUrl: "example.com/video",
					hash: 0,
					photo,
					document,
				}),
			}),
		});
		const webpageFound = new TotalList<Api.Message>();
		webpageFound.push(webpageMessage);
		read.mockResolvedValue(webpageFound);
		media.mockResolvedValue("/fixture/original.mp4");
		expect(serializeMessage(webpageMessage).media?.expectedBytes).toBe(
			"200000",
		);
		await source.download(15, "/fixture/original.mp4");
		expect(file.mock.calls).toHaveLength(1);
		expect(media.mock.calls.at(0)?.[0]).toBe(webpageMessage);
	} finally {
		peer.mockRestore();
		read.mockRestore();
		file.mockRestore();
		media.mockRestore();
		await client.destroy();
	}
});

test("a saved message is deleted only when Telegram says so, and a message of another chat is ignored", async () => {
	const { spyOn } = await import("bun:test");
	const { TelegramClient } = await import("teleproto");
	const { StringSession } = await import("teleproto/sessions");
	const { telegramSource } = await import("./telegram");
	const entity = new Api.User({ id: bigInt(123), self: true });
	class FixtureClient extends TelegramClient {
		override getEntity(input: EntityLike): Promise<Entity>;
		override getEntity(input: EntityLike[]): Promise<Entity[]>;
		override async getEntity(input: EntityLike | EntityLike[]): Promise<Entity | Entity[]> {
			return Array.isArray(input) ? input.map(() => entity) : entity;
		}
	}
	const client = new FixtureClient(new StringSession(""), 1, "fixture", {});
	const text = (id: number, user: number) => new Api.Message({ id, date: 1_700_000_000, peerId: new Api.PeerUser({ userId: bigInt(user) }), message: "fixture" });
	const spies = [
		spyOn(client, "getInputEntity").mockResolvedValue(new Api.InputPeerUser({ userId: bigInt(123), accessHash: bigInt(1) })),
		spyOn(client, "invoke").mockImplementation(async (request) => {
			if (!(request instanceof Api.messages.GetMessages)) throw new Error("Unexpected request");
			return new Api.messages.Messages({ topics: [], chats: [], users: [entity], messages: [text(1, 123), new Api.MessageEmpty({ id: 2 }), text(3, 999)] });
		}),
	];
	try {
		const answer = await (await telegramSource(client, "123")).read?.([1, 2, 3]);
		expect([answer?.messages.map(({ id }) => id), answer?.deleted]).toEqual([[1], [2]]);
		expect((await telegramSource(client, "123", 5)).read).toBeUndefined();
	} finally {
		for (const spy of spies) spy.mockRestore();
		await client.destroy();
	}
});
