import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  type Approval,
  type ApprovalCaller,
  type ApprovalRecipient,
  approval,
  approvalCaller,
  approvalRecipient,
  type ChatKey,
  type ChatKeyChat,
  type ChatKeyDraft,
  type ChatKeyUpdate,
  chatKey,
  OPERATOR_APPROVAL_KEY,
} from '@stitchgram/shared';
import { defineSqliteMigrations, runSqliteMigrations } from 'stitchkit/application';
import { AppError } from 'stitchkit/contract';
import { z } from 'zod';
import { digest } from '../testing/store';

const HOUR = 60 * 60_000;
const OPEN_APPROVALS = 20;
const MAX_RESULT = 64 * 1024;

const migrations = defineSqliteMigrations([
  {
    version: 1,
    name: 'access',
    statements: [
      'CREATE TABLE chat_keys(id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, value TEXT NOT NULL)',
      `CREATE TABLE approvals(
			id TEXT PRIMARY KEY, key_id TEXT NOT NULL, operation TEXT NOT NULL, chat TEXT NOT NULL,
			input TEXT, fields TEXT NOT NULL, messages TEXT NOT NULL, created INTEGER NOT NULL,
			expires INTEGER NOT NULL, decided INTEGER, state TEXT NOT NULL, code TEXT, result TEXT)`,
      'CREATE INDEX approvals_state ON approvals(state)',
    ],
  },
  {
    version: 2,
    name: 'conversation',
    statements: ['ALTER TABLE approvals ADD COLUMN conversation TEXT'],
  },
  {
    version: 3,
    name: 'one_shot_batch',
    statements: [
      'ALTER TABLE approvals ADD COLUMN account TEXT',
      'ALTER TABLE approvals ADD COLUMN caller TEXT',
      'ALTER TABLE approvals ADD COLUMN outside_allowlist INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE approvals ADD COLUMN items TEXT',
    ],
  },
]);

const json = z.string().transform((value) => JSON.parse(value));
const valueRow = z.object({ value: json.pipe(chatKey) });
const approvalRow = z.object({
  id: z.string(),
  key_id: z.string(),
  account: z.string().nullable(),
  caller: json.pipe(approvalCaller).nullable(),
  outside_allowlist: z.number(),
  items: json.pipe(z.array(approvalRecipient)).nullable(),
  operation: z.string(),
  chat: json,
  input: json.nullable(),
  fields: json,
  messages: json,
  conversation: z.string().nullable(),
  created: z.number(),
  expires: z.number(),
  state: z.string(),
  code: z.string().nullable(),
  result: json.nullable(),
});
const decisionRow = approval.pick({ state: true, code: true }).extend({
  decided: z.number().nullable(),
  expires: z.number(),
});

const refuse = (code: string, message: string, status = 403) =>
  new AppError(code, { message, status, retryable: false });

function operatorLabel(caller: ApprovalCaller | null): string {
  if (!caller) return 'Operator';
  const parts = [caller.agent, caller.project, caller.session].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Operator';
}

export type ApprovalResult = {
  state: 'succeeded' | 'refused' | 'failed' | 'unknown';
  code: string | null;
  result?: unknown;
};
/** What the owner decides about. `input` is the exact call that the service makes after the decision. */
export type ApprovalDraft = Pick<
  Approval,
  'operation' | 'chat' | 'fields' | 'messages' | 'conversation'
> & {
  account?: string | null;
  caller?: ApprovalCaller | null;
  outsideAllowlist?: boolean;
  items?: ApprovalRecipient[];
  input: unknown;
};

/** Keys for chosen chats and the writes that wait for the owner. Tokens are stored only as hashes. */
export class ChatKeyStore {
  private db: Database;
  private listeners = new Set<() => void>();

  constructor(
    path: string,
    private now: () => number = Date.now,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;',
    );
    runSqliteMigrations(this.db, { scope: 'access', migrations });
    // Telegram may have accepted a write that the previous process started. It is never sent again.
    this.db
      .query(
        "UPDATE approvals SET state='unknown', code='PROCESS_INTERRUPTED', input=NULL, fields='[]', messages='[]', items=NULL, decided=? WHERE state='running'",
      )
      .run(this.now());
    this.sweep();
    this.forget();
  }
  /** Erased content stays in the write-ahead log until it is copied into the database and the log is emptied. */
  private forget() {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  issue(
    draft: Omit<ChatKeyDraft, 'chats'> & { chats: ChatKeyChat[] | null },
    account: string,
  ) {
    const { durationMinutes, ...rest } = draft;
    const token = `tgk_${randomBytes(32).toString('base64url')}`;
    const key: ChatKey = {
      ...rest,
      id: crypto.randomUUID(),
      account,
      createdAt: this.now(),
      expiresAt: this.end(durationMinutes),
      revokedAt: null,
      lastUsedAt: null,
      reads: 0,
      writes: 0,
    };
    this.db
      .query('INSERT INTO chat_keys VALUES(?,?,?)')
      .run(key.id, digest(token), JSON.stringify(key));
    return { key, token };
  }
  private end(minutes: number | null) {
    return minutes === null ? null : this.now() + minutes * 60_000;
  }
  list(): ChatKey[] {
    return this.db
      .query('SELECT value FROM chat_keys ORDER BY rowid DESC LIMIT 200')
      .all()
      .map((row) => valueRow.parse(row).value);
  }
  /** The ID behind a token, also for a key that has ended. `current` decides whether it works. */
  resolve(token: string): string | null {
    const row = this.db
      .query('SELECT id FROM chat_keys WHERE token_hash=?')
      .get(digest(token));
    return row ? z.object({ id: z.string() }).parse(row).id : null;
  }
  get(id: string): ChatKey {
    const row = this.db.query('SELECT value FROM chat_keys WHERE id=?').get(id);
    if (!row) throw refuse('KEY_NOT_FOUND', 'There is no key with this ID.', 404);
    return valueRow.parse(row).value;
  }
  current(id: string): ChatKey {
    const key = this.get(id);
    if (key.revokedAt !== null) throw refuse('KEY_REVOKED', 'This key was revoked.');
    if (key.expiresAt !== null && key.expiresAt <= this.now())
      throw refuse('KEY_EXPIRED', 'This key has expired.');
    return key;
  }
  private save(key: ChatKey) {
    this.db
      .query('UPDATE chat_keys SET value=? WHERE id=?')
      .run(JSON.stringify(key), key.id);
    return key;
  }
  update({
    id,
    durationMinutes,
    ...changes
  }: Omit<ChatKeyUpdate, 'chats'> & { chats?: ChatKeyChat[] | null }): ChatKey {
    return this.db.transaction(() =>
      this.save({
        ...this.current(id),
        ...Object.fromEntries(
          Object.entries(changes).filter(([, value]) => value !== undefined),
        ),
        ...(durationMinutes === undefined
          ? {}
          : { expiresAt: this.end(durationMinutes) }),
      }),
    )();
  }
  revoke(id: string) {
    this.db.transaction(() => {
      const key = this.get(id);
      if (key.revokedAt === null) this.save({ ...key, revokedAt: this.now() });
      this.endWaiting('KEY_REVOKED', 'key_id=?', id);
    })();
    this.forget();
    this.changed();
  }
  private room(key: ChatKey, write: boolean) {
    const limit = write ? key.maxWrites : key.maxReads;
    if (limit !== null && (write ? key.writes : key.reads) >= limit)
      throw refuse(
        'KEY_LIMIT_REACHED',
        `This key has no ${write ? 'writes' : 'reads'} left.`,
      );
  }
  /** Counts one call before it runs. A call that fails later stays counted. */
  spend(id: string, write: boolean) {
    this.db.transaction(() => {
      const key = this.current(id);
      this.room(key, write);
      this.save({
        ...key,
        [write ? 'writes' : 'reads']: (write ? key.writes : key.reads) + 1,
        lastUsedAt: this.now(),
      });
    })();
  }

  /** Ends old requests and erases their content. Called before every use of requests and on a timer. */
  sweep() {
    this.endWaiting('APPROVAL_EXPIRED', 'expires<=?', this.now());
    const { changes } = this.db
      .query('UPDATE approvals SET result=NULL WHERE result IS NOT NULL AND decided<=?')
      .run(this.now() - HOUR);
    if (changes) this.forget();
    this.db
      .query(
        "DELETE FROM approvals WHERE state NOT IN ('waiting','running') AND decided<=?",
      )
      .run(this.now() - 7 * 24 * HOUR);
  }
  private endWaiting(
    code: string,
    where: 'expires<=?' | 'key_id=?',
    value: string | number,
  ) {
    const { changes } = this.db
      .query(
        `UPDATE approvals SET state='expired', code=?, input=NULL, fields='[]', messages='[]', items=NULL, decided=? WHERE state='waiting' AND ${where}`,
      )
      .run(code, this.now(), value);
    if (!changes) return;
    if (!this.db.inTransaction) this.forget();
    this.changed();
  }
  /** Refuses a request that cannot be saved: the key has ended, has no writes left or already waits for too many. */
  admit(keyId: string) {
    if (keyId !== OPERATOR_APPROVAL_KEY) {
      const key = this.current(keyId);
      this.room(key, true);
    }
    const { open } = z
      .object({ open: z.number() })
      .parse(
        this.db
          .query(
            "SELECT COUNT(*) AS open FROM approvals WHERE key_id=? AND state='waiting' AND expires>?",
          )
          .get(keyId, this.now()),
      );
    if (open >= OPEN_APPROVALS)
      throw refuse(
        'APPROVALS_FULL',
        `This key already has ${OPEN_APPROVALS} writes that wait for the owner.`,
        409,
      );
  }
  ask(keyId: string, draft: ApprovalDraft): { id: string; expiresAt: number } {
    this.sweep();
    const made = this.db.transaction(() => {
      this.admit(keyId);
      const id = crypto.randomUUID();
      const created = this.now();
      const expires = created + HOUR;
      const account =
        draft.account ??
        (keyId === OPERATOR_APPROVAL_KEY ? null : this.get(keyId).account);
      this.db
        .query(
          `INSERT INTO approvals(id,key_id,account,caller,outside_allowlist,items,operation,chat,input,fields,messages,conversation,created,expires,state)
				VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'waiting')`,
        )
        .run(
          id,
          keyId,
          account,
          draft.caller ? JSON.stringify(draft.caller) : null,
          draft.outsideAllowlist ? 1 : 0,
          draft.items?.length ? JSON.stringify(draft.items) : null,
          draft.operation,
          JSON.stringify(draft.chat),
          JSON.stringify(draft.input),
          JSON.stringify(draft.fields),
          JSON.stringify(draft.messages),
          draft.conversation ?? null,
          created,
          expires,
        );
      return { id, expiresAt: expires };
    })();
    this.changed();
    return made;
  }
  private read(row: unknown) {
    const {
      key_id,
      account,
      caller,
      outside_allowlist,
      items,
      created,
      expires,
      input,
      result,
      ...rest
    } = approvalRow.parse(row);
    const keyInfo =
      key_id === OPERATOR_APPROVAL_KEY
        ? { id: OPERATOR_APPROVAL_KEY, name: operatorLabel(caller), account }
        : (() => {
            const key = this.get(key_id);
            return { id: key.id, name: key.name, account: account ?? key.account };
          })();
    return {
      approval: approval.parse({
        ...rest,
        key: { id: keyInfo.id, name: keyInfo.name },
        account: keyInfo.account,
        ...(caller ? { caller } : {}),
        ...(outside_allowlist ? { outsideAllowlist: true } : {}),
        ...(items?.length ? { items } : {}),
        createdAt: created,
        expiresAt: expires,
      }),
      input,
      result,
    };
  }
  private find(id: string) {
    const row = this.db.query('SELECT * FROM approvals WHERE id=?').get(id);
    if (!row)
      throw refuse('APPROVAL_NOT_FOUND', 'There is no request with this ID.', 404);
    return this.read(row);
  }
  approvals(decided = false): Approval[] {
    this.sweep();
    return this.db
      .query(
        `SELECT * FROM approvals ${decided ? '' : "WHERE state='waiting'"} ORDER BY rowid DESC LIMIT 200`,
      )
      .all()
      .map((row) => this.read(row).approval);
  }
  waiting(): number {
    return z
      .object({ open: z.number() })
      .parse(
        this.db
          .query(
            "SELECT COUNT(*) AS open FROM approvals WHERE state='waiting' AND expires>?",
          )
          .get(this.now()),
      ).open;
  }
  /** How one request stands and when it was decided. It changes nothing, so a listener can call it. */
  decision(id: string) {
    const row = this.db
      .query('SELECT state, code, decided, expires FROM approvals WHERE id=?')
      .get(id);
    if (!row) return null;
    const { state, code, decided, expires } = decisionRow.parse(row);
    // A request ends at its hour, also when the service was off and noticed it later.
    const at =
      state === 'expired' && decided !== null ? Math.min(decided, expires) : decided;
    return { state, code, at };
  }
  /** One request of this key (or any request for the operator). A chat key sees only its own requests. */
  own(keyId: string, id: string) {
    this.sweep();
    const found = this.find(id);
    if (keyId !== OPERATOR_APPROVAL_KEY && found.approval.key.id !== keyId)
      throw refuse('APPROVAL_NOT_FOUND', 'There is no request with this ID.', 404);
    return {
      id,
      state: found.approval.state,
      code: found.approval.code,
      result: found.result,
    };
  }
  decide(id: string, allow: boolean) {
    return this.take(id, allow ? 'running' : 'denied', allow ? null : 'OWNER_DENIED');
  }
  /** The holder of the key (or the operator for its own request) no longer wants its write. */
  withdraw(keyId: string, id: string) {
    this.sweep();
    const found = this.find(id);
    if (found.approval.key.id !== keyId)
      throw refuse('APPROVAL_NOT_FOUND', 'There is no request with this ID.', 404);
    this.take(id, 'withdrawn', 'WITHDRAWN');
  }
  /** Takes a waiting request once. An allowed one is marked as running before anything is sent, and the content of another one is erased. */
  private take(
    id: string,
    state: 'running' | 'denied' | 'withdrawn',
    code: string | null,
  ): { approval: Approval; input: unknown } {
    this.sweep();
    const taken = this.db.transaction(() => {
      const found = this.find(id);
      if (found.approval.state !== 'waiting')
        throw refuse(
          'APPROVAL_CLOSED',
          `This request is already ${found.approval.state}.`,
          409,
        );
      this.db
        .query(
          `UPDATE approvals SET state=?, code=?, decided=?${state === 'running' ? '' : ", input=NULL, fields='[]', messages='[]', items=NULL"} WHERE id=?`,
        )
        .run(state, code, this.now(), id);
      return { approval: this.find(id).approval, input: found.input };
    })();
    if (state !== 'running') this.forget();
    this.changed();
    return taken;
  }
  finish(id: string, { state, code, result }: ApprovalResult): Approval {
    const text = result === undefined ? null : JSON.stringify(result);
    this.db
      .query(
        "UPDATE approvals SET state=?, code=?, result=?, input=NULL, fields='[]', messages='[]', items=NULL, decided=? WHERE id=?",
      )
      .run(
        state,
        code,
        text !== null && text.length <= MAX_RESULT ? text : null,
        this.now(),
        id,
      );
    this.forget();
    this.changed();
    return this.find(id).approval;
  }
  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed() {
    for (const listener of this.listeners) listener();
  }
  close() {
    this.db.close();
  }
}
