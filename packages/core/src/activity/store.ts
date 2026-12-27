import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  type ActivityEntry,
  type ActivityPage,
  type ActivityQuery,
  activityEntry,
} from '@stitchgram/shared';
import { defineSqliteMigrations, runSqliteMigrations } from 'stitchkit/application';
import { z } from 'zod';
import { callerOf, originOf } from './identity';
import { journalAction, journalTarget } from './names';

const DAY = 24 * 60 * 60_000;
/** Reads and anonymous refusals cannot displace the history of changes. */
const RETAINED_CHANGES = 50_000;
const RETAINED_READS = 20_000;
const PRUNE_EVERY = 200;
/** A write that waits for the owner is refused for now, and nothing is wrong with it. */
const PROBLEMS =
  "(outcome IN ('refused','failed','unknown') AND code IS NOT 'APPROVAL_REQUIRED')";
const DURABLE = "(kind!='read' AND principal!='none')";

const migrations = defineSqliteMigrations([
  {
    version: 1,
    name: 'activity',
    statements: [
      `CREATE TABLE activity(
				id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, duration INTEGER,
				service TEXT NOT NULL, operation TEXT NOT NULL, action TEXT, kind TEXT NOT NULL,
				outcome TEXT NOT NULL, code TEXT, caller TEXT NOT NULL, origin TEXT,
				transport TEXT NOT NULL, principal TEXT NOT NULL, lease TEXT, target TEXT,
				target_title TEXT, items INTEGER, client TEXT, process TEXT, mcp_client TEXT, address TEXT)`,
      'CREATE INDEX activity_at ON activity(at)',
      'CREATE INDEX activity_kind ON activity(kind, id)',
    ],
  },
  {
    version: 2,
    name: 'account',
    statements: [
      'ALTER TABLE activity ADD COLUMN account TEXT',
      "UPDATE activity SET account='main'",
    ],
  },
  {
    version: 3,
    name: 'chat-key',
    statements: ['ALTER TABLE activity ADD COLUMN chat_key TEXT'],
  },
  // The rule for names is code, so `cleanNames` does the work and then removes this mark.
  {
    version: 4,
    name: 'clean-names',
    statements: ['CREATE TABLE names_to_clean(mark INTEGER)'],
  },
  {
    version: 5,
    name: 'conversation',
    statements: [
      'ALTER TABLE activity ADD COLUMN conversation TEXT',
      'ALTER TABLE activity ADD COLUMN purpose TEXT',
      'CREATE INDEX activity_conversation ON activity(conversation, id)',
    ],
  },
  // The number of a request stays only until the write has ended.
  {
    version: 6,
    name: 'asked-owner',
    statements: [
      'ALTER TABLE activity ADD COLUMN open_request TEXT',
      'ALTER TABLE activity ADD COLUMN asked TEXT',
      'CREATE INDEX activity_open_request ON activity(open_request) WHERE open_request IS NOT NULL',
    ],
  },
]);

export type ActivityStart = Omit<
  ActivityEntry,
  'id' | 'at' | 'durationMs' | 'outcome' | 'code' | 'caller' | 'origin'
>;
export type ActivityFinish = Pick<ActivityEntry, 'outcome' | 'code'> & {
  /** The request that the call left for the owner. */
  request?: string;
};
/**
 * What the owner said to a write that asked. The record of the call keeps its own result, which is
 * the refusal, and `outcome` with `code` tells how the write ended.
 */
const askedOwner = activityEntry.pick({ outcome: true, code: true }).extend({
  state: z.enum(['waiting', 'allowed', 'denied', 'expired', 'withdrawn']),
  /** When it was decided. */
  at: z.number().nullable(),
});
export type AskedOwner = z.infer<typeof askedOwner>;

const json = z.string().transform((value) => JSON.parse(value));
const openRequest = z
  .object({ id: z.number(), open_request: z.string(), asked: json.pipe(askedOwner) })
  .transform(({ id, open_request, asked }) => ({ id, request: open_request, asked }));
const row = z
  .object({
    id: z.number(),
    at: z.number(),
    duration: z.number().nullable(),
    account: z.string().nullable(),
    service: z.string(),
    operation: z.string(),
    action: z.string().nullable(),
    kind: z.string(),
    outcome: z.string(),
    code: z.string().nullable(),
    caller: z.string(),
    origin: z.string().nullable(),
    transport: z.string(),
    principal: z.string(),
    lease: json.nullable(),
    target: z.string().nullable(),
    target_title: z.string().nullable(),
    items: z.number().nullable(),
    client: json.nullable(),
    process: json.nullable(),
    chat_key: json.nullable(),
    mcp_client: z.string().nullable(),
    address: z.string().nullable(),
    purpose: z.string().nullish(),
  })
  .transform(({ duration, lease, chat_key, target_title, mcp_client, ...rest }) => ({
    ...rest,
    durationMs: duration,
    grant: lease,
    key: chat_key,
    targetTitle: target_title,
    mcpClient: mcp_client,
  }))
  .pipe(activityEntry);

const like = (text: string) => text.replace(/[\\%_]/g, '\\$&');
const stringify = (value: unknown) => (value === null ? null : JSON.stringify(value));

/** Durable record of who called what, from where and with which outcome. */
export class ActivityStore {
  private db: Database;
  private listeners = new Set<() => void>();
  private sincePrune = 0;

  constructor(
    path: string,
    private now: () => number = Date.now,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;',
    );
    runSqliteMigrations(this.db, { scope: 'activity', migrations });
    this.cleanNames();
    // The previous process cannot report the result of these calls.
    this.db.exec(
      `UPDATE activity SET code='PROCESS_INTERRUPTED',
				outcome=CASE WHEN kind='effect' THEN 'unknown' ELSE 'failed' END
			WHERE outcome='running'`,
    );
    this.prune();
  }

  /** Older rows can hold invite links, phone numbers and texts. An interrupted pass starts again at the next start. */
  private cleanNames() {
    if (!this.db.query("SELECT 1 FROM sqlite_master WHERE name='names_to_clean'").get())
      return;
    this.db.transaction(() => {
      for (const [column, kept] of [
        ['target', journalTarget],
        ['action', journalAction],
      ] as const) {
        const update = this.db.query(`UPDATE activity SET ${column}=? WHERE ${column}=?`);
        const found = this.db
          .query(
            `SELECT DISTINCT ${column} AS name FROM activity WHERE ${column} IS NOT NULL`,
          )
          .all();
        for (const { name } of z.array(z.object({ name: z.string() })).parse(found)) {
          const next = kept(name);
          if (next !== name) update.run(next, name);
        }
      }
    })();
    // SQLite keeps replaced text in the free parts of its files until they are written again.
    this.db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE); DROP TABLE names_to_clean;');
  }

  private insert(entry: ActivityStart, result: ActivityFinish, duration: number | null) {
    const { id } = z.object({ id: z.number() }).parse(
      this.db
        .query(
          `INSERT INTO activity(at,duration,service,operation,action,kind,outcome,code,caller,origin,
						transport,principal,lease,target,target_title,items,client,process,mcp_client,address,account,chat_key,
						conversation,purpose)
					VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
        )
        .get(
          this.now(),
          duration,
          entry.service,
          entry.operation,
          entry.action,
          entry.kind,
          result.outcome,
          result.code,
          callerOf(entry),
          originOf(entry),
          entry.transport,
          entry.principal,
          stringify(entry.grant),
          entry.target,
          entry.targetTitle,
          entry.items,
          stringify(entry.client),
          stringify(entry.process),
          entry.mcpClient,
          entry.address,
          entry.account,
          stringify(entry.key),
          entry.client?.conversation ?? null,
          entry.purpose ?? null,
        ),
    );
    if (++this.sincePrune >= PRUNE_EVERY) this.prune();
    this.changed();
    return id;
  }
  begin(entry: ActivityStart): number {
    return this.insert(entry, { outcome: 'running', code: null }, null);
  }
  /** Record a call that was rejected before its handler. */
  refuse(entry: ActivityStart, code: string): number {
    return this.insert(entry, { outcome: 'refused', code }, 0);
  }
  finish(id: number, { outcome, code, request }: ActivityFinish) {
    const asked: AskedOwner | null = request
      ? { state: 'waiting', at: null, outcome, code }
      : null;
    this.db
      .query(
        'UPDATE activity SET outcome=?, code=?, duration=MAX(0,?-at), open_request=?, asked=? WHERE id=?',
      )
      .run(outcome, code, this.now(), request ?? null, stringify(asked), id);
    this.changed();
  }
  /** The writes that wait for the owner or were allowed and still run. */
  openRequests() {
    return z
      .array(openRequest)
      .parse(
        this.db
          .query(
            'SELECT id, open_request, asked FROM activity WHERE open_request IS NOT NULL',
          )
          .all(),
      );
  }
  settle(id: number, asked: AskedOwner) {
    this.db
      .query(
        'UPDATE activity SET asked=?, open_request=IIF(?, open_request, NULL) WHERE id=?',
      )
      .run(JSON.stringify(asked), asked.outcome === 'running', id);
    this.changed();
  }
  /** Null for a call that asked for nobody. */
  asked(id: number): AskedOwner | null {
    const found = this.db.query('SELECT asked FROM activity WHERE id=?').get(id);
    return found
      ? z.object({ asked: json.pipe(askedOwner).nullable() }).parse(found).asked
      : null;
  }
  /** Attach the process that owns the connection once the system reports it. */
  identify(id: number, process: NonNullable<ActivityEntry['process']>) {
    const entry = this.get(id);
    if (!entry) return;
    const known = { ...entry, process };
    this.db
      .query('UPDATE activity SET process=?, caller=?, origin=? WHERE id=?')
      .run(JSON.stringify(process), callerOf(known), originOf(known), id);
    this.changed();
  }
  get(id: number): ActivityEntry | null {
    const found = this.db.query('SELECT * FROM activity WHERE id=?').get(id);
    return found ? row.parse(found) : null;
  }
  /** `chat` holds every name of one chat: its ID and usernames. */
  list({
    chat,
    ...query
  }: Omit<ActivityQuery, 'chat'> & { chat?: string[] }): ActivityPage {
    const where: string[] = [];
    const values: SQLQueryBindings[] = [];
    if (query.changesOnly) where.push("kind!='read'");
    if (query.problemsOnly) where.push(PROBLEMS);
    if (query.kind) {
      where.push('kind=?');
      values.push(query.kind);
    }
    if (query.outcome) {
      where.push('outcome=?');
      values.push(query.outcome);
    }
    if (query.inAccount) {
      where.push('account=?');
      values.push(query.inAccount);
    }
    if (query.caller) {
      where.push('caller=?');
      values.push(query.caller);
    }
    if (query.conversation) {
      where.push('conversation=?');
      values.push(query.conversation);
    }
    if (chat) {
      const names = chat.flatMap((name) => [name, `@${name}`]);
      where.push(`target COLLATE NOCASE IN (${names.map(() => '?').join(',')})`);
      values.push(...names);
    }
    if (query.search) {
      const columns = [
        'operation',
        'action',
        'purpose',
        'target',
        'target_title',
        'caller',
        'origin',
        'code',
        'client',
        'process',
        'lease',
        'chat_key',
      ];
      where.push(`(${columns.map((name) => `${name} LIKE ? ESCAPE '\\'`).join(' OR ')})`);
      const pattern = `%${like(query.search)}%`;
      values.push(...columns.map(() => pattern));
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const { total } = z
      .object({ total: z.number() })
      .parse(
        this.db.query(`SELECT COUNT(*) AS total FROM activity ${filter}`).get(...values),
      );
    if (query.before !== undefined) {
      where.push('id<?');
      values.push(query.before);
    }
    const found = this.db
      .query(
        `SELECT * FROM activity ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
      )
      .all(...values, query.limit + 1)
      .map((value) => row.parse(value));
    const entries = found.slice(0, query.limit);
    return {
      entries,
      total,
      nextBefore: found.length > query.limit ? (entries.at(-1)?.id ?? null) : null,
    };
  }
  day() {
    const since = this.now() - DAY;
    const totals = z
      .object({ calls: z.number(), changes: z.number(), problems: z.number() })
      .parse(
        this.db
          .query(
            `SELECT COUNT(*) AS calls, COUNT(CASE WHEN kind!='read' THEN 1 END) AS changes,
							COUNT(CASE WHEN ${PROBLEMS} THEN 1 END) AS problems
						FROM activity WHERE at>=?`,
          )
          .get(since),
      );
    return { since, ...totals };
  }
  recordedSince(): number | null {
    return z
      .object({ at: z.number().nullable() })
      .parse(this.db.query('SELECT MIN(at) AS at FROM activity').get()).at;
  }
  /** SQLite reads `agent` from the row with the newest time, because MAX is the only extreme. */
  callers() {
    return z
      .array(
        z.object({
          name: z.string(),
          agent: z.string().nullable(),
          lastAt: z.number(),
          calls: z.number(),
          changes: z.number(),
        }),
      )
      .parse(
        this.db
          .query(
            `SELECT caller AS name, MAX(at) AS lastAt, COUNT(*) AS calls,
							COALESCE(client->>'harness', mcp_client) AS agent,
							COUNT(CASE WHEN kind!='read' THEN 1 END) AS changes
						FROM activity WHERE at>=? AND principal!='none'
						GROUP BY caller ORDER BY lastAt DESC LIMIT 100`,
          )
          .all(this.now() - 30 * DAY),
      );
  }
  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
  private prune() {
    this.sincePrune = 0;
    for (const [group, retained] of [
      [DURABLE, RETAINED_CHANGES],
      [`NOT ${DURABLE}`, RETAINED_READS],
    ] as const)
      this.db
        .query(
          `DELETE FROM activity WHERE ${group} AND id<=(
						SELECT id FROM activity WHERE ${group} ORDER BY id DESC LIMIT 1 OFFSET ?)`,
        )
        .run(retained);
  }
  close() {
    this.db.close();
  }
}
