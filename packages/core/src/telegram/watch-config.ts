import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomicSync } from 'stitchkit/files';

export type AllowedPeer = { id: number; note: string };

export type WatchConfig = {
  /** Whether inbound messages may wake the configured recipient. */
  enabled: boolean;
  /** Recipient address in machine:session format. */
  wakeTarget: string;
  /** Choose direct messages only or include groups and channels. */
  wakeOn: 'private' | 'all';
  /** ISO timestamp when the active window closes. */
  until: string;
  /** Peers eligible for replies. */
  replyAllowlist: AllowedPeer[];
  /** Reject sends to peers outside the allowlist. */
  replyGuard: boolean;
  /** Instructions preserved across recipient sessions. */
  mandate?: string;
};

const DEFAULTS: WatchConfig = {
  enabled: false,
  wakeTarget: '',
  wakeOn: 'private',
  until: new Date(0).toISOString(),
  replyAllowlist: [],
  replyGuard: true,
};

export interface RecipientList {
  load(): WatchConfig;
  save(cfg: WatchConfig): void;
}

/** The people one account may write to. Without the file, the list is empty and the guard is on. */
export function recipientList(file: string): RecipientList {
  return {
    load: () =>
      existsSync(file)
        ? { ...DEFAULTS, ...JSON.parse(readFileSync(file, 'utf8')) }
        : { ...DEFAULTS },
    save: (cfg) => writeFileAtomicSync(file, `${JSON.stringify(cfg, null, 2)}\n`),
  };
}

/** A peer that is already on the list keeps its place. */
export function withRecipient(cfg: WatchConfig, peer: AllowedPeer): WatchConfig {
  const same = ({ id }: AllowedPeer) => String(id) === String(peer.id);
  return {
    ...cfg,
    replyAllowlist: cfg.replyAllowlist.some(same)
      ? cfg.replyAllowlist.map((known) => (same(known) ? peer : known))
      : [...cfg.replyAllowlist, peer],
  };
}

export function withoutRecipient(cfg: WatchConfig, id: number): WatchConfig {
  return {
    ...cfg,
    replyAllowlist: cfg.replyAllowlist.filter((peer) => String(peer.id) !== String(id)),
  };
}

export function replyAllowed(cfg: WatchConfig, peerId: number | string): boolean {
  if (!cfg.replyGuard) return true;
  const id = String(peerId);
  return cfg.replyAllowlist.some((p) => String(p.id) === id);
}
