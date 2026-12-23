import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { SerializedError } from "./errors.js";
import type { AgentTranscript, StoredTranscript } from "../host/transcript.js";
import type {
  EventRecord,
  OperationRecord,
  RunCounts,
  RunRecord,
  RunStatus,
  SignalRecord,
} from "./types.js";

const SCHEMA_VERSION = 2;

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS runs (
        id                TEXT PRIMARY KEY,
        workflow          TEXT NOT NULL,
        input             TEXT NOT NULL,
        status            TEXT NOT NULL,
        output            TEXT,
        error             TEXT,
        waiting_for       TEXT,
        cancel_requested  INTEGER NOT NULL DEFAULT 0,
        current_seq       INTEGER NOT NULL DEFAULT 0,
        metadata          TEXT,
        lease_owner       TEXT,
        lease_expires_at  INTEGER,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        started_at        INTEGER,
        finished_at       INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
      CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_workflow ON runs(workflow);
      CREATE INDEX IF NOT EXISTS idx_runs_lease ON runs(status, lease_expires_at);

      CREATE TABLE IF NOT EXISTS operations (
        run_id        TEXT NOT NULL,
        seq           INTEGER NOT NULL,
        kind          TEXT NOT NULL,
        name          TEXT NOT NULL,
        status        TEXT NOT NULL,
        attempts      INTEGER NOT NULL DEFAULT 0,
        result        TEXT,
        error         TEXT,
        progress      TEXT,
        wake_at       INTEGER,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL,
        started_at    INTEGER,
        completed_at  INTEGER,
        PRIMARY KEY (run_id, seq),
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS signals (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id        TEXT NOT NULL,
        name          TEXT NOT NULL,
        payload       TEXT NOT NULL,
        consumed_seq  INTEGER,
        created_at    INTEGER NOT NULL,
        consumed_at   INTEGER,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_signals_lookup ON signals(run_id, name, consumed_seq, id);

      CREATE TABLE IF NOT EXISTS events (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id      TEXT NOT NULL,
        type        TEXT NOT NULL,
        data        TEXT,
        key         TEXT,
        created_at  INTEGER NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_events_dedupe ON events(run_id, key) WHERE key IS NOT NULL;
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS transcripts (
        run_id      TEXT NOT NULL,
        seq         INTEGER NOT NULL,
        session_id  TEXT NOT NULL,
        status      TEXT NOT NULL,
        data        TEXT NOT NULL,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (run_id, seq),
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_transcripts_run ON transcripts(run_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_transcripts_session ON transcripts(session_id);
    `,
  },
];

function parseJson<T>(text: string | null | undefined, fallback?: T): T | undefined {
  if (text === null || text === undefined) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function encodeResult(value: unknown): string {
  return JSON.stringify({ value });
}

function decodeResult(text: string | null | undefined): unknown {
  if (text === null || text === undefined) return undefined;
  const parsed = parseJson<{ value?: unknown }>(text);
  if (parsed && typeof parsed === "object" && "value" in parsed) return parsed.value;
  return undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function textOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export interface RunPatch {
  output?: unknown;
  error?: SerializedError | null;
  waitingFor?: RunRecord["waitingFor"] | null;
  cancelRequested?: boolean;
  currentSeq?: number;
  metadata?: Record<string, unknown> | null;
  leaseOwner?: string | null;
  leaseExpiresAt?: number | null;
  updatedAt?: number;
  startedAt?: number | null;
  finishedAt?: number | null;
  status?: RunStatus;
}

export interface RunFilter {
  status?: RunStatus | RunStatus[];
  workflow?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export type RecoveryKind = "started" | "resumed" | "reclaimed";

export interface ClaimedRun {
  run: RunRecord;
  recovery: RecoveryKind;
}

export interface OpPatch {
  status?: OperationRecord["status"];
  attempts?: number;
  result?: unknown;
  error?: SerializedError | null;
  progress?: unknown;
  wakeAt?: number | null;
  updatedAt?: number;
  startedAt?: number | null;
  completedAt?: number | null;
}

/** SQLite-backed journal for Durflow runs, operations, signals and events. */
export class DurflowStore {
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private transactionDepth = 0;

  constructor(path: string) {
    this.path = path;
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (path !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
    this.migrate();
  }

  private stmt(sql: string): StatementSync {
    let prepared = this.statements.get(sql);
    if (!prepared) {
      prepared = this.db.prepare(sql);
      this.statements.set(sql, prepared);
    }
    return prepared;
  }

  private migrate(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
    const current = Number(
      (this.stmt("SELECT value FROM meta WHERE key = ?").get("schema_version") as { value?: string } | undefined)?.value ?? 0,
    );
    for (const migration of MIGRATIONS) {
      if (migration.version <= current) continue;
      this.transaction(() => {
        this.db.exec(migration.sql);
        this.stmt("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
          "schema_version",
          String(migration.version),
        );
      });
    }
    if (MIGRATIONS.length === 0) {
      this.stmt("INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)").run("schema_version", String(SCHEMA_VERSION));
    }
  }

  /** Synchronous transaction with nesting support via savepoints. */
  transaction<T>(fn: () => T): T {
    if (this.transactionDepth > 0) {
      const savepoint = `df_sp_${this.transactionDepth}`;
      this.db.exec(`SAVEPOINT ${savepoint};`);
      this.transactionDepth += 1;
      try {
        const result = fn();
        this.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
        return result;
      } catch (error) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
        this.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
        throw error;
      } finally {
        this.transactionDepth -= 1;
      }
    }
    this.db.exec("BEGIN IMMEDIATE;");
    this.transactionDepth = 1;
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore rollback failure
      }
      throw error;
    } finally {
      this.transactionDepth = 0;
    }
  }

  close(): void {
    try {
      this.statements.clear();
      this.db.close();
    } catch {
      // already closed
    }
  }

  // ---------------------------------------------------------------------------
  // Runs
  // ---------------------------------------------------------------------------

  private rowToRun(row: Record<string, any>): RunRecord {
    const run: RunRecord = {
      id: String(row.id),
      workflow: String(row.workflow),
      input: parseJson(row.input, null),
      status: row.status as RunStatus,
      cancelRequested: Number(row.cancel_requested) === 1,
      currentSeq: Number(row.current_seq ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
    if (row.output !== null && row.output !== undefined) run.output = parseJson(row.output);
    if (row.error !== null && row.error !== undefined) run.error = parseJson<SerializedError>(row.error);
    if (row.waiting_for !== null && row.waiting_for !== undefined) run.waitingFor = parseJson(row.waiting_for, null);
    if (row.metadata !== null && row.metadata !== undefined) run.metadata = parseJson<Record<string, unknown>>(row.metadata);
    const startedAt = numberOrUndefined(row.started_at);
    if (startedAt !== undefined) run.startedAt = startedAt;
    const finishedAt = numberOrUndefined(row.finished_at);
    if (finishedAt !== undefined) run.finishedAt = finishedAt;
    const leaseOwner = textOrUndefined(row.lease_owner);
    if (leaseOwner !== undefined) run.leaseOwner = leaseOwner;
    const leaseExpiresAt = numberOrUndefined(row.lease_expires_at);
    if (leaseExpiresAt !== undefined) run.leaseExpiresAt = leaseExpiresAt;
    return run;
  }

  createRun(run: RunRecord): void {
    this.stmt(
      `INSERT INTO runs (id, workflow, input, status, output, error, waiting_for, cancel_requested, current_seq, metadata,
         lease_owner, lease_expires_at, created_at, updated_at, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.id,
      run.workflow,
      JSON.stringify(run.input ?? null),
      run.status,
      run.output === undefined ? null : JSON.stringify(run.output),
      run.error === undefined || run.error === null ? null : JSON.stringify(run.error),
      run.waitingFor ? JSON.stringify(run.waitingFor) : null,
      run.cancelRequested ? 1 : 0,
      run.currentSeq,
      run.metadata ? JSON.stringify(run.metadata) : null,
      run.leaseOwner ?? null,
      run.leaseExpiresAt ?? null,
      run.createdAt,
      run.updatedAt,
      run.startedAt ?? null,
      run.finishedAt ?? null,
    );
  }

  getRun(id: string): RunRecord | undefined {
    const row = this.stmt("SELECT * FROM runs WHERE id = ?").get(id) as Record<string, any> | undefined;
    return row ? this.rowToRun(row) : undefined;
  }

  updateRun(id: string, patch: RunPatch): RunRecord | undefined {
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (Object.prototype.hasOwnProperty.call(patch, "output")) {
      push("output", patch.output === undefined ? null : JSON.stringify(patch.output));
    }
    if (Object.prototype.hasOwnProperty.call(patch, "error")) {
      push("error", patch.error ? JSON.stringify(patch.error) : null);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "waitingFor")) {
      push("waiting_for", patch.waitingFor ? JSON.stringify(patch.waitingFor) : null);
    }
    if (patch.cancelRequested !== undefined) push("cancel_requested", patch.cancelRequested ? 1 : 0);
    if (patch.currentSeq !== undefined) push("current_seq", patch.currentSeq);
    if (Object.prototype.hasOwnProperty.call(patch, "metadata")) {
      push("metadata", patch.metadata === undefined || patch.metadata === null ? null : JSON.stringify(patch.metadata));
    }
    if (Object.prototype.hasOwnProperty.call(patch, "leaseOwner")) push("lease_owner", patch.leaseOwner ?? null);
    if (Object.prototype.hasOwnProperty.call(patch, "leaseExpiresAt")) {
      push("lease_expires_at", patch.leaseExpiresAt ?? null);
    }
    if (patch.updatedAt !== undefined) push("updated_at", patch.updatedAt);
    if (Object.prototype.hasOwnProperty.call(patch, "startedAt")) push("started_at", patch.startedAt ?? null);
    if (Object.prototype.hasOwnProperty.call(patch, "finishedAt")) push("finished_at", patch.finishedAt ?? null);
    if (patch.status !== undefined) push("status", patch.status);
    if (sets.length === 0) return this.getRun(id);
    values.push(id);
    this.stmt(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).run(...(values as any[]));
    return this.getRun(id);
  }

  private buildRunFilter(filter: RunFilter): { where: string; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.status) {
      const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
      if (statuses.length > 0) {
        clauses.push(`status IN (${statuses.map(() => "?").join(", ")})`);
        params.push(...statuses);
      }
    }
    if (filter.workflow) {
      clauses.push("workflow = ?");
      params.push(filter.workflow);
    }
    if (filter.search && filter.search.trim()) {
      const like = `%${filter.search.trim().replace(/[%_]/g, (match) => `\\${match}`)}%`;
      clauses.push("(id LIKE ? ESCAPE '\\' OR workflow LIKE ? ESCAPE '\\' OR input LIKE ? ESCAPE '\\')");
      params.push(like, like, like);
    }
    return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }

  listRuns(filter: RunFilter = {}): RunRecord[] {
    const { where, params } = this.buildRunFilter(filter);
    const limit = Math.max(1, Math.min(1000, Math.trunc(filter.limit ?? 100)));
    const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
    const rows = this.stmt(
      `SELECT * FROM runs ${where} ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ).all(...(params as any[]), limit, offset) as Array<Record<string, any>>;
    return rows.map((row) => this.rowToRun(row));
  }

  countRuns(filter: RunFilter = {}): number {
    const { where, params } = this.buildRunFilter(filter);
    const row = this.stmt(`SELECT COUNT(*) AS n FROM runs ${where}`).get(...(params as any[])) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  }

  /**
   * Atomically claim runnable runs: pending runs, or running runs whose worker
   * lease expired (crash recovery). Ordered oldest first.
   */
  claimRuns(input: { owner: string; now: number; leaseMs: number; limit: number }): ClaimedRun[] {
    const limit = Math.max(1, Math.trunc(input.limit));
    return this.transaction(() => {
      const rows = this.stmt(
        `SELECT * FROM runs
         WHERE status = 'pending' OR (status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?))
         ORDER BY created_at ASC, id ASC LIMIT ?`,
      ).all(input.now, limit) as Array<Record<string, any>>;
      const claimed: ClaimedRun[] = [];
      for (const row of rows) {
        const run = this.rowToRun(row);
        const wasPending = run.status === "pending";
        const recovery: RecoveryKind = !wasPending ? "reclaimed" : run.startedAt !== undefined ? "resumed" : "started";
        const startedAt = run.startedAt ?? input.now;
        const updated = this.updateRun(run.id, {
          status: "running",
          leaseOwner: input.owner,
          leaseExpiresAt: input.now + input.leaseMs,
          updatedAt: input.now,
          startedAt,
        });
        if (updated) claimed.push({ run: updated, recovery });
      }
      return claimed;
    });
  }

  /** Renew lease and report whether cancellation has been requested. */
  renewLease(runId: string, owner: string, now: number, leaseMs: number): { renewed: boolean; cancelRequested: boolean } {
    return this.transaction(() => {
      const result = this.stmt(
        "UPDATE runs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND lease_owner = ? AND status = 'running'",
      ).run(now + leaseMs, now, runId, owner);
      const row = this.stmt("SELECT cancel_requested FROM runs WHERE id = ?").get(runId) as
        | { cancel_requested?: number }
        | undefined;
      return {
        renewed: Number(result.changes) > 0,
        cancelRequested: Number(row?.cancel_requested ?? 0) === 1,
      };
    });
  }

  /** Move waiting runs whose timer is due back to pending. Returns woken run ids. */
  wakeDueTimers(now: number): string[] {
    return this.transaction(() => {
      const rows = this.stmt("SELECT * FROM runs WHERE status = 'waiting'").all() as Array<Record<string, any>>;
      const woken: string[] = [];
      for (const row of rows) {
        const run = this.rowToRun(row);
        if (run.waitingFor?.kind === "timer" && run.waitingFor.dueAt <= now) {
          this.updateRun(run.id, { status: "pending", waitingFor: null, updatedAt: now });
          woken.push(run.id);
        }
      }
      return woken;
    });
  }

  counts(): RunCounts {
    const counts: RunCounts = { total: 0, pending: 0, running: 0, waiting: 0, completed: 0, failed: 0, cancelled: 0 };
    const rows = this.stmt("SELECT status, COUNT(*) AS n FROM runs GROUP BY status").all() as Array<{
      status: string;
      n: number;
    }>;
    for (const row of rows) {
      const n = Number(row.n ?? 0);
      counts.total += n;
      if (row.status in counts) (counts as any)[row.status] = n;
    }
    return counts;
  }

  // ---------------------------------------------------------------------------
  // Operations (journaled steps)
  // ---------------------------------------------------------------------------

  private rowToOp(row: Record<string, any>): OperationRecord {
    const op: OperationRecord = {
      runId: String(row.run_id),
      seq: Number(row.seq),
      kind: row.kind as OperationRecord["kind"],
      name: String(row.name),
      status: row.status as OperationRecord["status"],
      attempts: Number(row.attempts ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
    if (row.result !== null && row.result !== undefined) op.result = decodeResult(row.result);
    if (row.error !== null && row.error !== undefined) op.error = parseJson<SerializedError>(row.error);
    if (row.progress !== null && row.progress !== undefined) op.progress = parseJson(row.progress);
    const wakeAt = numberOrUndefined(row.wake_at);
    if (wakeAt !== undefined) op.wakeAt = wakeAt;
    const startedAt = numberOrUndefined(row.started_at);
    if (startedAt !== undefined) op.startedAt = startedAt;
    const completedAt = numberOrUndefined(row.completed_at);
    if (completedAt !== undefined) op.completedAt = completedAt;
    return op;
  }

  listOps(runId: string): OperationRecord[] {
    const rows = this.stmt("SELECT * FROM operations WHERE run_id = ? ORDER BY seq ASC").all(runId) as Array<
      Record<string, any>
    >;
    return rows.map((row) => this.rowToOp(row));
  }

  getOp(runId: string, seq: number): OperationRecord | undefined {
    const row = this.stmt("SELECT * FROM operations WHERE run_id = ? AND seq = ?").get(runId, seq) as
      | Record<string, any>
      | undefined;
    return row ? this.rowToOp(row) : undefined;
  }

  insertOp(op: OperationRecord): void {
    this.stmt(
      `INSERT INTO operations (run_id, seq, kind, name, status, attempts, result, error, progress, wake_at,
         created_at, updated_at, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      op.runId,
      op.seq,
      op.kind,
      op.name,
      op.status,
      op.attempts,
      op.result === undefined ? null : encodeResult(op.result),
      op.error ? JSON.stringify(op.error) : null,
      op.progress === undefined ? null : JSON.stringify(op.progress),
      op.wakeAt ?? null,
      op.createdAt,
      op.updatedAt,
      op.startedAt ?? null,
      op.completedAt ?? null,
    );
  }

  updateOp(runId: string, seq: number, patch: OpPatch): OperationRecord | undefined {
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.status !== undefined) push("status", patch.status);
    if (patch.attempts !== undefined) push("attempts", patch.attempts);
    if (Object.prototype.hasOwnProperty.call(patch, "result")) {
      push("result", patch.result === undefined ? null : encodeResult(patch.result));
    }
    if (Object.prototype.hasOwnProperty.call(patch, "error")) {
      push("error", patch.error ? JSON.stringify(patch.error) : null);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "progress")) {
      push("progress", patch.progress === undefined || patch.progress === null ? null : JSON.stringify(patch.progress));
    }
    if (Object.prototype.hasOwnProperty.call(patch, "wakeAt")) push("wake_at", patch.wakeAt ?? null);
    if (patch.updatedAt !== undefined) push("updated_at", patch.updatedAt);
    if (Object.prototype.hasOwnProperty.call(patch, "startedAt")) push("started_at", patch.startedAt ?? null);
    if (Object.prototype.hasOwnProperty.call(patch, "completedAt")) push("completed_at", patch.completedAt ?? null);
    if (sets.length === 0) return this.getOp(runId, seq);
    values.push(runId, seq);
    this.stmt(`UPDATE operations SET ${sets.join(", ")} WHERE run_id = ? AND seq = ?`).run(...(values as any[]));
    return this.getOp(runId, seq);
  }

  // ---------------------------------------------------------------------------
  // Signals
  // ---------------------------------------------------------------------------

  private rowToSignal(row: Record<string, any>): SignalRecord {
    const signal: SignalRecord = {
      id: Number(row.id),
      runId: String(row.run_id),
      name: String(row.name),
      payload: parseJson(row.payload, null),
      createdAt: Number(row.created_at),
    };
    const consumedSeq = numberOrUndefined(row.consumed_seq);
    if (consumedSeq !== undefined) signal.consumedSeq = consumedSeq;
    const consumedAt = numberOrUndefined(row.consumed_at);
    if (consumedAt !== undefined) signal.consumedAt = consumedAt;
    return signal;
  }

  addSignal(runId: string, name: string, payload: unknown, now: number): SignalRecord {
    const result = this.stmt(
      "INSERT INTO signals (run_id, name, payload, consumed_seq, created_at, consumed_at) VALUES (?, ?, ?, NULL, ?, NULL)",
    ).run(runId, name, JSON.stringify(payload ?? null), now);
    const id = Number(result.lastInsertRowid);
    const row = this.stmt("SELECT * FROM signals WHERE id = ?").get(id) as Record<string, any>;
    return this.rowToSignal(row);
  }

  listSignals(runId: string): SignalRecord[] {
    const rows = this.stmt("SELECT * FROM signals WHERE run_id = ? ORDER BY id ASC").all(runId) as Array<
      Record<string, any>
    >;
    return rows.map((row) => this.rowToSignal(row));
  }

  hasUnconsumedSignal(runId: string, name: string): boolean {
    const row = this.stmt(
      "SELECT 1 AS found FROM signals WHERE run_id = ? AND name = ? AND consumed_seq IS NULL LIMIT 1",
    ).get(runId, name) as { found?: number } | undefined;
    return Boolean(row);
  }

  /** Consume the oldest unconsumed signal with the given name, tagging it with the waiting op seq. */
  consumeNextSignal(runId: string, name: string, seq: number, now: number): SignalRecord | undefined {
    return this.transaction(() => {
      const row = this.stmt(
        "SELECT * FROM signals WHERE run_id = ? AND name = ? AND consumed_seq IS NULL ORDER BY id ASC LIMIT 1",
      ).get(runId, name) as Record<string, any> | undefined;
      if (!row) return undefined;
      this.stmt("UPDATE signals SET consumed_seq = ?, consumed_at = ? WHERE id = ?").run(seq, now, Number(row.id));
      return this.rowToSignal({
        ...row,
        consumed_seq: seq,
        consumed_at: now,
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  private rowToEvent(row: Record<string, any>): EventRecord {
    const event: EventRecord = {
      id: Number(row.id),
      runId: String(row.run_id),
      type: String(row.type),
      createdAt: Number(row.created_at),
    };
    if (row.data !== null && row.data !== undefined) event.data = parseJson(row.data);
    const key = textOrUndefined(row.key);
    if (key !== undefined) event.key = key;
    return event;
  }

  /**
   * Append an event. When `key` is supplied the insert is idempotent per run
   * (INSERT OR IGNORE); returns undefined when an event with that key already exists.
   */
  addEvent(
    runId: string,
    type: string,
    data?: unknown,
    options: { key?: string; createdAt?: number } = {},
  ): EventRecord | undefined {
    const result = this.stmt(
      "INSERT OR IGNORE INTO events (run_id, type, data, key, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(
      runId,
      type,
      data === undefined ? null : JSON.stringify(data),
      options.key ?? null,
      options.createdAt ?? Date.now(),
    );
    if (Number(result.changes) === 0) return undefined;
    const row = this.stmt("SELECT * FROM events WHERE id = ?").get(Number(result.lastInsertRowid)) as
      | Record<string, any>
      | undefined;
    return row ? this.rowToEvent(row) : undefined;
  }

  listEvents(runId: string, options: { afterId?: number; limit?: number } = {}): EventRecord[] {
    const afterId = Math.max(0, Math.trunc(options.afterId ?? 0));
    const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 2000)));
    const rows = this.stmt(
      "SELECT * FROM events WHERE run_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
    ).all(runId, afterId, limit) as Array<Record<string, any>>;
    return rows.map((row) => this.rowToEvent(row));
  }

  // ---------------------------------------------------------------------------
  // Agent transcripts (live/durable chat snapshots per agent/lifecycle op)
  // ---------------------------------------------------------------------------

  private rowToTranscript(row: Record<string, any>): StoredTranscript | undefined {
    const data = parseJson<AgentTranscript>(row.data);
    if (!data || typeof data !== "object") return undefined;
    return {
      runId: String(row.run_id),
      seq: Number(row.seq),
      sessionID: String(row.session_id),
      status: String(row.status),
      data,
      updatedAt: Number(row.updated_at),
    };
  }

  /** Insert or replace the latest transcript snapshot for a run operation. */
  saveTranscript(runId: string, seq: number, sessionID: string, transcript: AgentTranscript, updatedAt: number): void {
    this.stmt(
      `INSERT INTO transcripts (run_id, seq, session_id, status, data, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, seq) DO UPDATE SET
         session_id = excluded.session_id,
         status = excluded.status,
         data = excluded.data,
         updated_at = excluded.updated_at`,
    ).run(runId, seq, sessionID, transcript.status, JSON.stringify(transcript), updatedAt);
  }

  getTranscript(runId: string, seq: number): StoredTranscript | undefined {
    const row = this.stmt("SELECT * FROM transcripts WHERE run_id = ? AND seq = ?").get(runId, seq) as
      | Record<string, any>
      | undefined;
    return row ? this.rowToTranscript(row) : undefined;
  }

  listTranscripts(runId: string): StoredTranscript[] {
    const rows = this.stmt("SELECT * FROM transcripts WHERE run_id = ? ORDER BY seq ASC").all(runId) as Array<
      Record<string, any>
    >;
    return rows.map((row) => this.rowToTranscript(row)).filter((item): item is StoredTranscript => item !== undefined);
  }
}
