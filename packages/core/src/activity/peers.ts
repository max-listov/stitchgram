import type { ActivityPeers } from '@stitchgram/shared';

export type KnownPeer = ActivityPeers['peers'][number];
const FOUND = 30;
const SAVED_MESSAGES = 'Saved Messages';

/**
 * Chats seen while the account loads its dialogs, the most recent first, and peers found
 * by username since then. It makes no Telegram requests.
 */
export class KnownPeers {
  private known = new Map<string, KnownPeer>();
  private ids = new Map<string, string>();
  /** The user of the account. The chat with this user is called Saved Messages in Telegram. */
  self: string | null = null;

  add(peer: KnownPeer) {
    this.known.set(
      peer.id,
      peer.id === this.self ? { ...peer, title: SAVED_MESSAGES } : peer,
    );
    if (peer.username) this.ids.set(peer.username.toLowerCase(), peer.id);
  }
  get(id: string): KnownPeer | null {
    return this.known.get(id) ?? null;
  }
  title(target: string | null): string | null {
    if (!target) return null;
    const id = this.id(target);
    return id === 'me' ? SAVED_MESSAGES : (id && this.known.get(id)?.title) || null;
  }
  /** An unknown username has no ID here: looking it up would cost a Telegram request. */
  id(target: string): string | null {
    const name = bareName(target);
    return /^-?\d{1,20}$/.test(name) || name === 'me'
      ? name
      : (this.ids.get(name.toLowerCase()) ?? null);
  }
  /** An exact ID or username comes first, then names that begin with the text. */
  search(text: string, kinds?: readonly KnownPeer['kind'][]): KnownPeer[] {
    const wanted = bareName(text).toLowerCase();
    const rank = ({ id, title, username }: KnownPeer) => {
      const names = [title.toLowerCase(), username?.toLowerCase() ?? ''];
      if (!wanted || id === wanted || names[1] === wanted) return 0;
      if (names.some((name) => name.startsWith(wanted))) return 1;
      return names.some((name) => name.includes(wanted)) ? 2 : null;
    };
    return [...this.known.values()]
      .filter(({ kind }) => !kinds || kinds.includes(kind))
      .flatMap((peer) => {
        const order = rank(peer);
        return order === null ? [] : [{ peer, order }];
      })
      .sort((a, b) => a.order - b.order)
      .slice(0, FOUND)
      .map(({ peer }) => peer);
  }
}

export const bareName = (target: string) =>
  target
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?t\.me\//i, '')
    .replace(/^@/, '')
    .replace(/\/.*$/, '');
