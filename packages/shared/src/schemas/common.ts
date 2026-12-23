import { z } from "zod";

export const channel = z.union([z.string().trim().min(1), z.number().int()]);
export const id = z.number().int().positive();
export const messageIds = z.array(id).min(1).max(100);
export const parseMode = z.enum(["html", "markdown"]).optional();
export const dir = z.string().trim().min(1);
export const base = z.strictObject({ channel });
export const ok = z.literal(true);
export const time = z.iso.datetime({ offset: true });
/** An outward action that one careless call must not start. */
export const confirm = z.literal(true);
export const messageResult = z.object({ ok, messageId: id });
