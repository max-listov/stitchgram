import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  testGrant,
  type testGrantInput,
  type testGrantUpdate,
  testReceipt,
  testResult,
} from '@stitchgram/shared';
import type { z } from 'zod';

/** Test access refusal with a machine code, a human-readable reason and an HTTP status. */
export class TestRefusal extends Error {
  constructor(
    readonly code: string,
    message: string = code,
    readonly status = 403,
  ) {
    super(message);
  }
}
const DAY = 24 * 60 * 60_000;
/** The text of a conversation with a bot stays this long. */
export const TEXT_KEPT = 30 * DAY;
/** Within that time only the newest writes of a grant keep their text. Reads have a smaller limit in `finish`. */
const WRITES_WITH_TEXT = 1_000;
const PRUNE_EVERY = 200;
const READS = "operation IN ('history','message','media')";
/** An outcome that nobody knows has to be cleared up by a person, so its record stays. */
const COMPLETED = "json_extract(result,'$.outcome') IN ('succeeded','refused')";
/** `overview` tells from it when the grant was used last. */
const NOT_NEWEST = 'rowid NOT IN (SELECT MAX(rowid) FROM test_actions GROUP BY grant_id)';
const HAS_TEXT =
  "(json_type(result,'$.messages') IS NOT NULL OR json_type(result,'$.callbackText') IS NOT NULL)";
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
type Grant = z.infer<typeof testGrant>;
type Result = z.infer<typeof testResult>;
type ReservedAction = { operation: string; messageId?: number; pressIntent?: string };
type ActionRow = { fingerprint: string; operation: string; result: string };
type AuditRow = {
  action_key: string;
  operation: string;
  at: number;
  outcome: string;
  code: string | null;
};

function pressBinding(action: ReservedAction) {
  return action.operation === 'click' &&
    action.pressIntent &&
    action.messageId !== undefined
    ? { intent: action.pressIntent, messageId: action.messageId }
    : undefined;
}

export class TestStore {
  private db: Database;
  private sincePrune = 0;
  constructor(
    path: string,
    private now: () => number = Date.now,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS test_grants(id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS test_actions(grant_id TEXT NOT NULL, action_key TEXT NOT NULL, fingerprint TEXT NOT NULL, operation TEXT NOT NULL, at INTEGER NOT NULL, result TEXT NOT NULL, PRIMARY KEY(grant_id, action_key));`);
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS test_security(id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, operation TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL)',
    );
    // An interrupted dispatch is never replayed on restart.
    this.db.exec(
      `UPDATE test_actions SET result=json_set(result,'$.outcome','unknown','$.code','PROCESS_INTERRUPTED') WHERE json_extract(result,'$.outcome')='running'`,
    );
    this.db.exec(
      "UPDATE test_actions SET result=json_set(json_remove(result,'$.media','$.navigation'),'$.code',coalesce(json_extract(result,'$.code'),'PAYLOAD_NOT_RETAINED')) WHERE json_type(result,'$.media') IS NOT NULL OR json_type(result,'$.navigation') IS NOT NULL",
    );
    this.prune();
    // Before version 1 a deleted text stayed in the free pages of the file.
    if (
      this.db.query<{ user_version: number }, []>('PRAGMA user_version').get()
        ?.user_version === 0
    )
      this.db.exec('VACUUM; PRAGMA user_version=1; PRAGMA wal_checkpoint(TRUNCATE)');
  }
  /** Forgets old conversations. A write of a grant that still works keeps its key, so nothing is sent twice. */
  prune() {
    this.sincePrune = 0;
    const before = this.now() - TEXT_KEPT;
    const changed = this.db.transaction(() => {
      const read = this.db
        .query(
          `DELETE FROM test_actions WHERE ${READS} AND ${COMPLETED} AND at<? AND ${NOT_NEWEST}`,
        )
        .run(before);
      const ended = this.db
        .query(
          `DELETE FROM test_actions WHERE ${COMPLETED} AND at<?1 AND ${NOT_NEWEST} AND grant_id IN (
            SELECT id FROM test_grants WHERE min(
              coalesce(json_extract(value,'$.revokedAt'),?1), coalesce(json_extract(value,'$.expiresAt'),?1))<?1)`,
        )
        .run(before);
      const text = this.db
        .query(
          `UPDATE test_actions SET result=json_set(json_remove(result,'$.messages','$.callbackText'),
            '$.code',coalesce(json_extract(result,'$.code'),'PAYLOAD_NOT_RETAINED'))
          WHERE ${HAS_TEXT} AND (at<? OR rowid IN (
            SELECT rowid FROM (SELECT rowid, row_number() OVER (PARTITION BY grant_id ORDER BY rowid DESC) AS age
              FROM test_actions WHERE NOT ${READS}) WHERE age>?))`,
        )
        .run(before, WRITES_WITH_TEXT);
      return read.changes + ended.changes + text.changes;
    })();
    // The log of the database would keep what was removed.
    if (changed > 0) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  issue(
    input: z.infer<typeof testGrantInput>,
    account: string,
    botName: string,
    minMessageId: number,
  ) {
    return this.db.transaction(() => {
      const active = this.db
        .query(
          "SELECT 1 FROM test_grants WHERE json_extract(value,'$.account')=? AND json_extract(value,'$.peer')=? AND (json_extract(value,'$.expiresAt') IS NULL OR json_extract(value,'$.expiresAt')>?) AND json_extract(value,'$.revokedAt') IS NULL",
        )
        .get(account, input.peer, this.now());
      if (active) throw new TestRefusal('BOT_ALREADY_LEASED');
      const token = `tgt_${randomBytes(32).toString('base64url')}`;
      const grant: Grant = {
        issuedBy: input.operator ?? 'StitchGram owner',
        revokedBy: null,
        id: crypto.randomUUID(),
        account,
        botName,
        ...input,
        createdAt: this.now(),
        expiresAt:
          input.durationMinutes === null
            ? null
            : this.now() + input.durationMinutes * 60_000,
        revokedAt: null,
        minMessageId,
        reads: 0,
        writes: 0,
      };
      const value = testGrant.parse(grant);
      this.db
        .query('INSERT INTO test_grants VALUES(?,?,?)')
        .run(value.id, digest(token), JSON.stringify(value));
      this.security(value.id, 'grant.issue', value.issuedBy);
      return { grant: value, token };
    })();
  }
  list(): Grant[] {
    return this.db
      .query<{ value: string }, []>(
        'SELECT value FROM test_grants ORDER BY rowid DESC LIMIT 200',
      )
      .all()
      .map(({ value }) => testGrant.parse(JSON.parse(value)));
  }
  /** Every grant with the time of its last action. The newest receipt of a grant is never pruned. */
  overview() {
    const used = new Map(
      this.db
        .query<{ id: string; at: number }, []>(
          'SELECT grant_id AS id, MAX(at) AS at FROM test_actions GROUP BY grant_id',
        )
        .all()
        .map(({ id, at }) => [id, at]),
    );
    return this.list().map((grant) => ({
      ...grant,
      lastUsedAt: used.get(grant.id) ?? null,
    }));
  }
  get(id: string): Grant {
    const row = this.db
      .query<{ value: string }, [string]>('SELECT value FROM test_grants WHERE id=?')
      .get(id);
    if (!row) throw new TestRefusal('GRANT_NOT_FOUND');
    return testGrant.parse(JSON.parse(row.value));
  }
  current(id: string) {
    const g = this.get(id);
    if (g.revokedAt !== null) throw new TestRefusal('GRANT_REVOKED');
    if (g.expiresAt !== null && g.expiresAt <= this.now())
      throw new TestRefusal('GRANT_EXPIRED');
    return g;
  }
  resolve(token: string): string | null {
    const r = this.db
      .query<{ id: string }, [string]>('SELECT id FROM test_grants WHERE token_hash=?')
      .get(digest(token));
    if (!r) return null;
    try {
      this.current(r.id);
      return r.id;
    } catch {
      return null;
    }
  }
  /** Changes a grant that still works. An ended grant needs a new key. */
  update(input: z.infer<typeof testGrantUpdate>) {
    return this.db.transaction(() => {
      const {
        id,
        operator = 'StitchGram owner',
        durationMinutes,
        effectsAcknowledged: _,
        ...changes
      } = input;
      const grant = testGrant.parse({
        ...this.current(id),
        ...Object.fromEntries(
          Object.entries(changes).filter(([, value]) => value !== undefined),
        ),
        ...(durationMinutes === undefined
          ? {}
          : {
              expiresAt:
                durationMinutes === null ? null : this.now() + durationMinutes * 60_000,
            }),
      });
      this.save(grant);
      this.security(id, 'grant.update', operator);
      return grant;
    })();
  }
  revoke(id: string, operator = 'StitchGram owner') {
    return this.db.transaction(() => {
      const g = this.get(id);
      if (g.revokedAt === null) {
        g.revokedAt = this.now();
        g.revokedBy = operator;
        this.save(g);
        this.security(id, 'grant.revoke', operator);
      }
      return { ok: true };
    })();
  }
  private security(id: string, operation: string, actor: string) {
    this.db
      .query('INSERT INTO test_security VALUES(?,?,?,?,?)')
      .run(crypto.randomUUID(), id, operation, actor, this.now());
  }
  private save(g: Grant) {
    this.db
      .query('UPDATE test_grants SET value=? WHERE id=?')
      .run(JSON.stringify(g), g.id);
  }
  private actionRow(id: string, key: string) {
    return this.db
      .query<ActionRow, [string, string]>(
        'SELECT fingerprint,operation,result FROM test_actions WHERE grant_id=? AND action_key=?',
      )
      .get(id, key);
  }
  receipt(id: string, key: string) {
    this.current(id);
    const found = this.actionRow(id, key);
    return testReceipt.parse({
      receipt: found ? { ...JSON.parse(found.result), operation: found.operation } : null,
    });
  }
  replay(id: string, key: string, action: ReservedAction) {
    const found = this.actionRow(id, key);
    if (!found) return null;
    const result = testResult.parse(JSON.parse(found.result));
    const press = pressBinding(action);
    if (
      found.fingerprint !== digest(JSON.stringify(action)) &&
      !(press && found.operation === 'click' && result.press?.intent === press.intent)
    )
      throw new TestRefusal('ACTION_KEY_CONFLICT');
    return result;
  }
  reserve(id: string, key: string, action: ReservedAction) {
    return this.db.transaction(() => {
      const g = this.current(id);
      const existing = this.replay(id, key, action);
      if (existing) return { grant: g, existing };
      const write =
        action.operation === 'send' ||
        action.operation === 'click' ||
        action.operation === 'upload';
      if (write && !g.allowWrites) throw new TestRefusal('WRITES_DISABLED');
      if (
        (action.operation === 'media' || action.operation === 'upload') &&
        !g.allowMedia
      )
        throw new TestRefusal('MEDIA_DISABLED');
      const ceiling = write ? g.maxWrites : g.maxReads;
      if (ceiling !== null && (write ? g.writes : g.reads) >= ceiling)
        throw new TestRefusal('QUOTA_EXHAUSTED');
      if (write) g.writes++;
      else g.reads++;
      this.save(g);
      this.db.query('INSERT INTO test_actions VALUES(?,?,?,?,?,?)').run(
        id,
        key,
        digest(JSON.stringify(action)),
        action.operation,
        this.now(),
        JSON.stringify({
          actionKey: key,
          outcome: 'running',
          press: pressBinding(action),
        }),
      );
      return { grant: g, existing: null };
    })();
  }
  finish(id: string, result: Result) {
    const { media, navigation, ...receipt } = testResult.parse(result);
    const stored =
      media || navigation
        ? { ...receipt, code: receipt.code ?? 'PAYLOAD_NOT_RETAINED' }
        : receipt;
    this.db
      .query(
        "UPDATE test_actions SET result=json_patch(?,json_object('press',json_extract(result,'$.press'))) WHERE grant_id=? AND action_key=?",
      )
      .run(JSON.stringify(stored), id, result.actionKey);
    // Read receipts are a bounded cache; write/unknown-effect dedupe remains durable.
    this.db
      .query(
        `DELETE FROM test_actions WHERE grant_id=? AND ${READS} AND json_extract(result,'$.outcome')!='running' AND rowid NOT IN (SELECT rowid FROM test_actions WHERE grant_id=? AND ${READS} AND json_extract(result,'$.outcome')!='running' ORDER BY rowid DESC LIMIT 200)`,
      )
      .run(id, id);
    if (++this.sincePrune >= PRUNE_EVERY) this.prune();
    return result;
  }
  audit(id: string) {
    this.get(id);
    const security = this.db
      .query<{ id: string; operation: string; actor: string; at: number }, [string]>(
        'SELECT * FROM test_security WHERE grant_id=? ORDER BY rowid DESC LIMIT 20',
      )
      .all(id)
      .map((r) => ({
        actionKey: r.id,
        operation: r.operation,
        at: r.at,
        outcome: 'allowed',
        code: null,
        actor: r.actor,
      }));
    return [
      ...security,
      ...this.db
        .query<AuditRow, [string]>(
          "SELECT action_key,operation,at,json_extract(result,'$.outcome') AS outcome,json_extract(result,'$.code') AS code FROM test_actions WHERE grant_id=? ORDER BY rowid DESC LIMIT 100",
        )
        .all(id)
        .map((r) => ({
          actionKey: r.action_key,
          operation: r.operation,
          at: r.at,
          outcome: r.outcome,
          code: r.code,
          actor: this.get(id).subject,
        })),
    ]
      .sort((a, b) => b.at - a.at)
      .slice(0, 100);
  }
  close() {
    this.db.close();
  }
}
