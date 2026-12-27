import { createHash } from 'node:crypto';

const KEPT = 500;

/** Chat photos by digest. A step names the digest, and the reader asks for each photo once. */
export function chatPictures(changed: () => void) {
  const digests = new Map<string, string | null>();
  const images = new Map<string, string>();
  const loading = new Map<string, Promise<void>>();

  async function load(chat: string, read: () => Promise<string | null>) {
    const base64 = await read().catch(() => null);
    const digest =
      base64 && createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
    digests.delete(chat);
    digests.set(chat, digest || null);
    if (digest && base64) images.set(digest, base64);
    for (const oldest of digests.keys()) {
      if (digests.size <= KEPT) break;
      images.delete(digests.get(oldest) ?? '');
      digests.delete(oldest);
    }
    if (digest) changed();
  }
  return {
    /** The digest when the photo is here. Otherwise the photo is read and `changed` follows. */
    digest(chat: string, read: () => Promise<string | null>): string | null {
      const known = digests.get(chat);
      if (known === undefined && !loading.has(chat))
        loading.set(
          chat,
          load(chat, read).finally(() => loading.delete(chat)),
        );
      return known ?? null;
    },
    image: (digest: string) => images.get(digest) ?? null,
    /** Settles when every photo that was asked for is here or is not available. */
    settled: () => Promise.all(loading.values()),
  };
}
