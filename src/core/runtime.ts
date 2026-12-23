import { randomBytes } from "node:crypto";
import { RunContext } from "./context.js";
import {
  CancelledError,
  DurflowError,
  NonDeterminismError,
  RuntimeStoppedError,
  RunConflictError,
  RunNotFoundError,
  SuspendError,
  WorkflowNotFoundError,
  WorkflowValidationError,
  serializeError,
} from "./errors.js";
import { DurflowStore, type ClaimedRun, type RunFilter } from "./store.js";
import type {
  EventRecord,
  OperationRecord,
  RunCounts,
  RunRecord,
  RunStatus,
  SignalRecord,
  WaitingFor,
} from "./types.js";
import type { DurflowHost } from "../host/types.js";
import type { PublicWorkflowInfo, WorkflowDefinition } from "../workflows/types.js";
import type { LifecycleBridge } from "../integrations/lifecycle.js";
import type { AgentTranscript } from "../host/transcript.js";
import { isWorkflowDefinition } from "../workflows/types.js";

export type RuntimeLogLevel = "debug" | "info" | "warn" | "error";

export interface DurflowRuntimeOptions {
  /** SQLite database path (":memory:" for tests). */
  storePath: string;
  host: DurflowHost;
  /** Injectable clock in ms since epoch. Defaults to Date.now. */
  clock?: () => number;
  pollIntervalMs?: number;
  leaseMs?: number;
  maxConcurrentRuns?: number;
  /** Unique worker id; defaults to a random id. */
  instanceId?: string;
  /** Optional opencode-lifecycle integration bridge for ctx.lifecycle. */
  lifecycle?: LifecycleBridge;
  /** Poll interval (ms) for live agent transcript snapshots while waiting. */
  transcriptPollIntervalMs?: number;
  onLog?: (level: RuntimeLogLevel, message: string, meta?: Record<string, unknown>) => void;
}

export interface CreateRunInput {
  workflow: string;
  input?: unknown;
  id?: string;
  metadata?: Record<string, unknown>;
}

export interface RunDetail {
  run: RunRecord;
  operations: OperationRecord[];
  events: EventRecord[];
  signals: SignalRecord[];
}

export interface RunListResult {
  runs: RunRecord[];
  total: number;
}

export interface RuntimeStats {
  counts: RunCounts;
  active: number;
  worker: {
    instanceId: string;
    started: boolean;
    maxConcurrentRuns: number;
    pollIntervalMs: number;
    leaseMs: number;
  };
  workflows: number;
}

export interface SignalResult {
  signal: SignalRecord;
  run: RunRecord;
}

export interface RunTranscriptEntry {
  sessionID: string;
  /** Operation seq this entry is anchored to (latest/active one when ops share a session). */
  seq: number;
  /** All operation seqs that share this session (e.g. lifecycle start + wait). */
  operationSeqs: number[];
  kind: "agent" | "lifecycle";
  name: string;
  operationStatus: OperationRecord["status"];
  /** True while an operation for this session is still running. */
  active: boolean;
  lifecycleRunId?: string;
  updatedAt: number;
  transcript: AgentTranscript;
}

export interface RunTranscriptsResult {
  runId: string;
  runStatus: RunStatus;
  transcripts: RunTranscriptEntry[];
}

const WORKFLOW_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function isTerminalStatus(status: RunStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function assertSerializable(value: unknown, label: string): void {
  try {
    JSON.stringify(value === undefined ? null : value);
  } catch (error) {
    throw new DurflowError(`${label} is not JSON serializable: ${error instanceof Error ? error.message : String(error)}`, {
      code: "serialization_error",
      retryable: false,
      cause: error,
    });
  }
}

function validateWorkflowDefinition(definition: unknown): WorkflowDefinition {
  if (!isWorkflowDefinition(definition)) {
    throw new WorkflowValidationError("Workflow definition must be an object with a string `name` and function `handler`.");
  }
  const candidate = definition as WorkflowDefinition;
  if (!WORKFLOW_NAME_PATTERN.test(candidate.name)) {
    throw new WorkflowValidationError(
      `Invalid workflow name "${candidate.name}". Use 1-128 characters from letters, digits, "_", ".", ":", "/", "-" and start with a letter or digit.`,
    );
  }
  if (candidate.description !== undefined && typeof candidate.description !== "string") {
    throw new WorkflowValidationError(`Workflow "${candidate.name}" description must be a string.`);
  }
  return {
    name: candidate.name,
    description: candidate.description,
    inputExample: candidate.inputExample,
    builtIn: candidate.builtIn === true,
    source: candidate.source,
    handler: candidate.handler,
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/**
 * Single-node durable workflow runtime. Drives runs against the SQLite journal,
 * owns worker leases, and exposes run/signal/cancel APIs for the plugin, CLI,
 * HTTP server and tests.
 */
export class DurflowRuntime {
  readonly owner: string;
  readonly store: DurflowStore;
  private readonly host: DurflowHost;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly maxConcurrentRuns: number;
  private readonly lifecycle: LifecycleBridge | undefined;
  private readonly transcriptPollIntervalMs: number | undefined;
  private readonly onLog: ((level: RuntimeLogLevel, message: string, meta?: Record<string, unknown>) => void) | undefined;
  private readonly workflows = new Map<string, WorkflowDefinition>();
  private readonly active = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private readonly listeners = new Set<(event: EventRecord) => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private started = false;
  private stopped = false;
  private scheduleQueued = false;
  private closed = false;

  constructor(options: DurflowRuntimeOptions) {
    if (!options || typeof options.storePath !== "string" || !options.storePath) {
      throw new DurflowError("DurflowRuntime requires a storePath.", { code: "invalid_options" });
    }
    if (!options.host) throw new DurflowError("DurflowRuntime requires a host.", { code: "invalid_options" });
    this.host = options.host;
    this.now = options.clock ?? (() => Date.now());
    this.pollIntervalMs = clampInt(options.pollIntervalMs, 100, 10, 60_000);
    this.leaseMs = clampInt(options.leaseMs, 10_000, 100, 3_600_000);
    this.maxConcurrentRuns = clampInt(options.maxConcurrentRuns, 4, 1, 64);
    this.owner = options.instanceId ?? `df_${randomBytes(6).toString("hex")}`;
    this.lifecycle = options.lifecycle;
    this.transcriptPollIntervalMs = options.transcriptPollIntervalMs;
    this.onLog = options.onLog;
    this.store = new DurflowStore(options.storePath);
  }

  private log(level: RuntimeLogLevel, message: string, meta?: Record<string, unknown>): void {
    try {
      this.onLog?.(level, message, meta);
    } catch {
      // logging must never break execution
    }
  }

  // ---------------------------------------------------------------------------
  // Workflow registry
  // ---------------------------------------------------------------------------

  register(definition: WorkflowDefinition): WorkflowDefinition {
    const validated = validateWorkflowDefinition(definition);
    this.workflows.set(validated.name, validated);
    return validated;
  }

  registerMany(definitions: readonly WorkflowDefinition[]): WorkflowDefinition[] {
    return definitions.map((definition) => this.register(definition));
  }

  /** Replace the entire registry atomically and return the active definitions. */
  replaceWorkflows(definitions: readonly WorkflowDefinition[]): WorkflowDefinition[] {
    const validated = definitions.map((definition) => validateWorkflowDefinition(definition));
    const names = new Set<string>();
    for (const definition of validated) {
      if (names.has(definition.name)) {
        throw new WorkflowValidationError(`Duplicate workflow name "${definition.name}".`);
      }
      names.add(definition.name);
    }
    this.workflows.clear();
    for (const definition of validated) this.workflows.set(definition.name, definition);
    return validated;
  }

  hasWorkflow(name: string): boolean {
    return this.workflows.has(name);
  }

  getWorkflow(name: string): WorkflowDefinition | undefined {
    return this.workflows.get(name);
  }

  listWorkflows(): PublicWorkflowInfo[] {
    return Array.from(this.workflows.values())
      .map((definition) => ({
        name: definition.name,
        description: definition.description,
        inputExample: definition.inputExample,
        builtIn: definition.builtIn === true,
        source: definition.source,
      }))
      .sort((a, b) => Number(a.builtIn) - Number(b.builtIn) || a.name.localeCompare(b.name));
  }

  // ---------------------------------------------------------------------------
  // Event bus
  // ---------------------------------------------------------------------------

  subscribe(listener: (event: EventRecord) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: EventRecord): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.log("warn", "Event listener failed", { error: String(error) });
      }
    }
  }

  private recordEvent(runId: string, type: string, data?: unknown, options: { key?: string } = {}): EventRecord | undefined {
    const event = this.store.addEvent(runId, type, data, { key: options.key, createdAt: this.now() });
    if (event) this.emit(event);
    return event;
  }

  // ---------------------------------------------------------------------------
  // Public run API
  // ---------------------------------------------------------------------------

  createRun(input: CreateRunInput): RunRecord {
    if (!input || typeof input.workflow !== "string" || !input.workflow) {
      throw new DurflowError("createRun requires a workflow name.", { code: "invalid_request" });
    }
    if (!this.workflows.has(input.workflow)) throw new WorkflowNotFoundError(input.workflow);
    if (input.input !== undefined) assertSerializable(input.input, "Run input");
    if (input.metadata !== undefined) {
      if (input.metadata === null || typeof input.metadata !== "object" || Array.isArray(input.metadata)) {
        throw new DurflowError("Run metadata must be an object.", { code: "invalid_request" });
      }
      assertSerializable(input.metadata, "Run metadata");
    }
    let id: string;
    if (input.id !== undefined) {
      if (typeof input.id !== "string" || !RUN_ID_PATTERN.test(input.id)) {
        throw new DurflowError(
          "Run id must be 1-128 characters from letters, digits, \"_\", \".\", \":\", \"-\" and start with a letter or digit.",
          { code: "invalid_run_id" },
        );
      }
      id = input.id;
    } else {
      id = `run_${randomBytes(8).toString("hex")}`;
    }

    const now = this.now();
    let created: RunRecord | undefined;
    let createdEvent: EventRecord | undefined;
    try {
      this.store.transaction(() => {
        if (this.store.getRun(id)) throw new RunConflictError(`Run "${id}" already exists.`);
        const run: RunRecord = {
          id,
          workflow: input.workflow,
          input: input.input === undefined ? null : input.input,
          status: "pending",
          cancelRequested: false,
          currentSeq: 0,
          metadata: input.metadata,
          createdAt: now,
          updatedAt: now,
        };
        this.store.createRun(run);
        created = run;
        createdEvent = this.store.addEvent(
          run.id,
          "run.created",
          { workflow: run.workflow, input: run.input, metadata: run.metadata },
          { createdAt: now },
        );
      });
    } catch (error) {
      if (error instanceof RunConflictError) throw error;
      throw error;
    }
    if (createdEvent) this.emit(createdEvent);
    this.schedule();
    return created!;
  }

  getRun(runId: string): RunRecord | undefined {
    return this.store.getRun(runId);
  }

  requireRun(runId: string): RunRecord {
    const run = this.store.getRun(runId);
    if (!run) throw new RunNotFoundError(runId);
    return run;
  }

  getRunDetail(runId: string): RunDetail {
    const run = this.requireRun(runId);
    return {
      run,
      operations: this.store.listOps(runId),
      events: this.store.listEvents(runId),
      signals: this.store.listSignals(runId),
    };
  }

  getRunEvents(runId: string, afterId = 0): EventRecord[] {
    this.requireRun(runId);
    return this.store.listEvents(runId, { afterId });
  }

  /**
   * Aggregated chat transcripts for every agent/lifecycle session in a run.
   * Live-fetches from the host/lifecycle bridge while an operation is running
   * (or when no snapshot exists yet) and stores the snapshot; falls back to
   * journaled snapshots after completion/crash so transcripts stay viewable.
   */
  async getRunTranscripts(runId: string): Promise<RunTranscriptsResult> {
    const run = this.requireRun(runId);
    const ops = this.store.listOps(runId);
    const storedRows = this.store.listTranscripts(runId);
    const storedBySeq = new Map(storedRows.map((row) => [row.seq, row]));
    const entries = new Map<string, RunTranscriptEntry>();
    const now = this.now();

    const asRecord = (value: unknown): Record<string, any> =>
      value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
    const firstString = (...values: unknown[]): string | undefined => {
      for (const value of values) if (typeof value === "string" && value) return value;
      return undefined;
    };

    const persist = (seq: number, sessionID: string, transcript: AgentTranscript) => {
      try {
        this.store.saveTranscript(runId, seq, sessionID, { ...transcript, sessionID: transcript.sessionID || sessionID }, now);
      } catch {
        // observability only
      }
    };

    const extractOpInfo = (op: OperationRecord): { sessionID?: string; lifecycleRunId?: string } => {
      const result = asRecord(op.result);
      const progress = asRecord(op.progress);
      if (op.kind === "agent") return { sessionID: firstString(result.sessionID, progress.sessionID) };
      const detail = asRecord(result.detail);
      return {
        sessionID: firstString(result.sessionID, result.run?.sessionID, detail.run?.sessionID, detail.summary?.sessionID, progress.sessionID),
        lifecycleRunId: firstString(result.runId, detail.summary?.id, detail.run?.id, progress.runId),
      };
    };
    // correlate lifecycle start/wait operations that share a lifecycle run id
    const lifecycleSessions = new Map<string, string>();
    for (const op of ops) {
      if (op.kind !== "lifecycle") continue;
      const info = extractOpInfo(op);
      if (info.lifecycleRunId && info.sessionID) lifecycleSessions.set(info.lifecycleRunId, info.sessionID);
    }

    for (const op of ops) {
      if (op.kind !== "agent" && op.kind !== "lifecycle") continue;
      const info = extractOpInfo(op);
      let sessionID = info.sessionID;
      const lifecycleRunId = info.lifecycleRunId;
      if (op.kind === "lifecycle" && !sessionID && lifecycleRunId) sessionID = lifecycleSessions.get(lifecycleRunId);
      if (!sessionID) continue;
      const stored = storedBySeq.get(op.seq);
      const active = op.status === "running";
      let transcript: AgentTranscript | undefined;
      if (op.kind === "agent" && this.host.readSessionTranscript && (active || !stored)) {
        try {
          const live = await this.host.readSessionTranscript(sessionID, { active });
          if (live) {
            transcript = live;
            persist(op.seq, sessionID, live);
          }
        } catch {
          // fall back to stored snapshot
        }
      } else if (op.kind === "lifecycle" && this.lifecycle?.readSessionTranscript && (active || !stored)) {
        try {
          const live = await this.lifecycle.readSessionTranscript(sessionID);
          if (live) {
            transcript = live;
            persist(op.seq, sessionID, live);
          }
        } catch {
          // fall back to stored snapshot
        }
      }
      if (!transcript) transcript = stored?.data;
      if (!transcript) continue;
      const entry: RunTranscriptEntry = {
        sessionID,
        seq: op.seq,
        operationSeqs: [op.seq],
        kind: op.kind,
        name: op.name,
        operationStatus: op.status,
        active,
        updatedAt: stored?.updatedAt ?? transcript.updatedAt ?? now,
        transcript,
      };
      if (lifecycleRunId) entry.lifecycleRunId = lifecycleRunId;
      const existing = entries.get(sessionID);
      if (!existing) {
        entries.set(sessionID, entry);
        continue;
      }
      const seqs = Array.from(new Set([...existing.operationSeqs, ...entry.operationSeqs])).sort((a, b) => a - b);
      const preferNew = active && !existing.active ? true : existing.active && !active ? false : entry.seq >= existing.seq;
      const chosen = preferNew ? entry : existing;
      chosen.operationSeqs = seqs;
      chosen.active = existing.active || active;
      chosen.lifecycleRunId = chosen.lifecycleRunId ?? existing.lifecycleRunId ?? entry.lifecycleRunId;
      chosen.updatedAt = Math.max(chosen.updatedAt ?? 0, existing.updatedAt ?? 0, entry.updatedAt ?? 0);
      entries.set(sessionID, chosen);
    }

    const transcripts = Array.from(entries.values()).sort(
      (a, b) => Number(b.active) - Number(a.active) || b.seq - a.seq,
    );
    return { runId, runStatus: run.status, transcripts };
  }

  listRuns(filter: RunFilter = {}): RunListResult {
    return {
      runs: this.store.listRuns(filter),
      total: this.store.countRuns(filter),
    };
  }

  getStats(): RuntimeStats {
    return {
      counts: this.store.counts(),
      active: this.active.size,
      worker: {
        instanceId: this.owner,
        started: this.started && !this.stopped,
        maxConcurrentRuns: this.maxConcurrentRuns,
        pollIntervalMs: this.pollIntervalMs,
        leaseMs: this.leaseMs,
      },
      workflows: this.workflows.size,
    };
  }

  /**
   * Deliver a named signal. If the run is waiting on this signal it becomes
   * pending and the worker resumes it; otherwise the signal is queued for the
   * next durable wait of that name.
   */
  sendSignal(runId: string, name: string, payload?: unknown): SignalResult {
    const trimmedName = typeof name === "string" ? name.trim() : "";
    if (!trimmedName) throw new DurflowError("Signal name must be a non-empty string.", { code: "invalid_signal" });
    if (trimmedName.length > 128) throw new DurflowError("Signal name must be at most 128 characters.", { code: "invalid_signal" });
    if (payload !== undefined) assertSerializable(payload, "Signal payload");

    const now = this.now();
    let result: SignalResult | undefined;
    let receivedEvent: EventRecord | undefined;
    this.store.transaction(() => {
      const run = this.store.getRun(runId);
      if (!run) throw new RunNotFoundError(runId);
      if (isTerminalStatus(run.status)) {
        throw new RunConflictError(`Run "${runId}" is ${run.status} and cannot receive signals.`);
      }
      const signal = this.store.addSignal(runId, trimmedName, payload === undefined ? null : payload, now);
      receivedEvent = this.store.addEvent(
        runId,
        "signal.received",
        { signalId: signal.id, name: trimmedName, payload: signal.payload },
        { createdAt: now },
      );
      let updated = run;
      if (run.status === "waiting" && run.waitingFor?.kind === "signal" && run.waitingFor.name === trimmedName) {
        updated = this.store.updateRun(runId, { status: "pending", waitingFor: null, updatedAt: now }) ?? run;
      }
      result = { signal, run: updated };
    });
    if (receivedEvent) this.emit(receivedEvent);
    this.schedule();
    return result!;
  }

  /**
   * Request cancellation. Pending/waiting runs are cancelled immediately;
   * running runs are flagged and their step boundary observes the cancellation.
   */
  cancel(runId: string, reason?: string): { run: RunRecord; immediate: boolean } {
    const message = typeof reason === "string" && reason.trim() ? reason.trim() : "Run was cancelled.";
    const now = this.now();
    let outcome: { run: RunRecord; immediate: boolean } | undefined;
    let event: EventRecord | undefined;
    this.store.transaction(() => {
      const run = this.store.getRun(runId);
      if (!run) throw new RunNotFoundError(runId);
      if (isTerminalStatus(run.status)) {
        throw new RunConflictError(`Run "${runId}" is already ${run.status}.`);
      }
      if (run.status === "pending" || run.status === "waiting") {
        const updated = this.store.updateRun(runId, {
          status: "cancelled",
          cancelRequested: true,
          waitingFor: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          error: serializeError(new CancelledError(message)),
          finishedAt: now,
          updatedAt: now,
        });
        event = this.store.addEvent(runId, "run.cancelled", { reason: message }, { key: "run.finished", createdAt: now });
        outcome = { run: updated ?? run, immediate: true };
        return;
      }
      const updated = this.store.updateRun(runId, { cancelRequested: true, updatedAt: now }) ?? run;
      event = this.store.addEvent(runId, "cancel.requested", { reason: message }, { createdAt: now });
      outcome = { run: updated, immediate: false };
    });
    if (event) this.emit(event);
    if (outcome && !outcome.immediate) {
      const active = this.active.get(runId);
      if (active && !active.controller.signal.aborted) {
        active.controller.abort(new CancelledError(message));
      }
    }
    this.schedule();
    return outcome!;
  }

  // ---------------------------------------------------------------------------
  // Worker lifecycle
  // ---------------------------------------------------------------------------

  /** Start background scheduling (timers + pending runs). */
  start(): void {
    if (this.closed) throw new DurflowError("Runtime is closed.", { code: "runtime_closed" });
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.timer = setInterval(() => this.schedule(), this.pollIntervalMs);
    (this.timer as unknown as { unref?: () => void }).unref?.();
    this.schedule();
  }

  /**
   * Stop scheduling and wait for in-flight executions to finish or suspend.
   * With `{ abort: true }`, in-flight executions are interrupted and their
   * runs are released back to `pending` so a new worker can resume them.
   */
  async stop(options: { abort?: boolean } = {}): Promise<void> {
    this.stopped = true;
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    const entries = Array.from(this.active.values());
    if (options.abort) {
      for (const entry of entries) {
        if (!entry.controller.signal.aborted) entry.controller.abort(new RuntimeStoppedError());
      }
    }
    await Promise.allSettled(entries.map((entry) => entry.promise));
  }

  /** Stop the worker and close the SQLite store. */
  async close(options: { abort?: boolean } = {}): Promise<void> {
    if (this.closed) return;
    await this.stop(options);
    this.closed = true;
    this.store.close();
  }

  private schedule(): void {
    if (!this.started || this.stopped || this.closed) return;
    if (this.scheduleQueued) return;
    this.scheduleQueued = true;
    queueMicrotask(() => {
      this.scheduleQueued = false;
      if (!this.started || this.stopped || this.closed) return;
      try {
        this.kick();
      } catch (error) {
        this.log("error", "Worker kick failed", { error: String(error) });
      }
    });
  }

  /** One background wake-up: release due timers and claim runs into free slots. */
  private kick(): void {
    const now = this.now();
    this.store.wakeDueTimers(now);
    const slots = this.maxConcurrentRuns - this.active.size;
    if (slots <= 0) return;
    const claimed = this.store.claimRuns({ owner: this.owner, now, leaseMs: this.leaseMs, limit: slots });
    for (const item of claimed) this.launch(item);
  }

  /**
   * Deterministically drain runnable work for tests: claims pending/due/expired
   * runs and awaits them until each completes, fails or suspends.
   */
  async drain(): Promise<void> {
    for (let round = 0; round < 100_000; round += 1) {
      if (this.closed) throw new DurflowError("Runtime is closed.", { code: "runtime_closed" });
      const now = this.now();
      this.store.wakeDueTimers(now);
      const slots = this.maxConcurrentRuns - this.active.size;
      if (slots > 0) {
        const claimed = this.store.claimRuns({ owner: this.owner, now, leaseMs: this.leaseMs, limit: slots });
        for (const item of claimed) this.launch(item);
      }
      if (this.active.size === 0) break;
      await Promise.allSettled(Array.from(this.active.values()).map((entry) => entry.promise));
    }
  }

  private launch(claimed: ClaimedRun): void {
    const runId = claimed.run.id;
    if (this.active.has(runId)) return;
    const controller = new AbortController();
    const entry: { controller: AbortController; promise: Promise<void> } = {
      controller,
      promise: Promise.resolve(),
    };
    this.active.set(runId, entry);
    entry.promise = this.executeClaimed(claimed, controller)
      .catch((error) => {
        this.log("error", "Unexpected execution failure", { runId, error: String(error) });
      })
      .finally(() => {
        this.active.delete(runId);
        this.schedule();
      });
  }

  // ---------------------------------------------------------------------------
  // Execution
  // ---------------------------------------------------------------------------

  private async executeClaimed(claimed: ClaimedRun, controller: AbortController): Promise<void> {
    const { run, recovery } = claimed;
    const runId = run.id;
    const startedNow = this.now();
    if (recovery === "started") {
      this.recordEvent(runId, "run.started", { workflow: run.workflow, owner: this.owner });
    } else if (recovery === "resumed") {
      this.recordEvent(runId, "run.resumed", { workflow: run.workflow, owner: this.owner });
    } else {
      this.recordEvent(runId, "run.reclaimed", { workflow: run.workflow, owner: this.owner });
    }

    let leaseLost = false;
    const heartbeatEvery = Math.max(25, Math.floor(this.leaseMs / 3));
    const heartbeat = setInterval(() => {
      try {
        const beatNow = this.now();
        const status = this.store.renewLease(runId, this.owner, beatNow, this.leaseMs);
        if (!status.renewed) {
          leaseLost = true;
          if (!controller.signal.aborted) controller.abort(new CancelledError("Lease lost to another worker."));
          return;
        }
        if (status.cancelRequested && !controller.signal.aborted) {
          controller.abort(new CancelledError("Run was cancelled."));
        }
      } catch (error) {
        this.log("warn", "Lease heartbeat failed", { runId, error: String(error) });
      }
    }, heartbeatEvery);
    (heartbeat as unknown as { unref?: () => void }).unref?.();

    const emitEvent = (event: EventRecord) => this.emit(event);

    try {
      const definition = this.workflows.get(run.workflow);
      if (!definition) throw new WorkflowNotFoundError(run.workflow);
      const context = new RunContext({
        run,
        store: this.store,
        host: this.host,
        now: this.now,
        signal: controller.signal,
        emitEvent,
        lifecycle: this.lifecycle,
        transcriptPollIntervalMs: this.transcriptPollIntervalMs,
      });
      const output = await definition.handler(context, run.input);
      if (leaseLost) return;
      if (controller.signal.aborted && controller.signal.reason instanceof RuntimeStoppedError) {
        this.releaseInterruptedRun(run.id, emitEvent);
        return;
      }
      if (controller.signal.aborted || this.store.getRun(runId)?.cancelRequested) {
        const reason = controller.signal.reason instanceof CancelledError ? controller.signal.reason.message : "Run was cancelled.";
        this.persistCancellation(run, reason, emitEvent);
        return;
      }
      assertSerializable(output, "Workflow output");

      const finishedAt = this.now();
      let event: EventRecord | undefined;
      this.store.transaction(() => {
        this.store.updateRun(runId, {
          status: "completed",
          output,
          error: null,
          waitingFor: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt,
          updatedAt: finishedAt,
        });
        event = this.store.addEvent(
          runId,
          "run.completed",
          { durationMs: Math.max(0, finishedAt - (run.startedAt ?? startedNow)) },
          { key: "run.finished", createdAt: finishedAt },
        );
      });
      if (event) emitEvent(event);
    } catch (error) {
      if (leaseLost) return;
      if (controller.signal.aborted && controller.signal.reason instanceof RuntimeStoppedError) {
        this.releaseInterruptedRun(run.id, emitEvent);
        return;
      }
      if (error instanceof RuntimeStoppedError) {
        this.releaseInterruptedRun(run.id, emitEvent);
        return;
      }

      if (error instanceof SuspendError) {
        if (controller.signal.aborted) {
          this.persistCancellation(run, "Run was cancelled.", emitEvent);
          return;
        }
        const now = this.now();
        if (error.kind === "signal") {
          // A signal may have arrived between the wait check and here.
          if (this.store.hasUnconsumedSignal(runId, error.target)) {
            let event: EventRecord | undefined;
            this.store.transaction(() => {
              this.store.updateRun(runId, {
                status: "pending",
                waitingFor: null,
                leaseOwner: null,
                leaseExpiresAt: null,
                updatedAt: now,
              });
              event = this.store.addEvent(runId, "run.resumed", { workflow: run.workflow, reason: "signal_queued" }, { createdAt: now });
            });
            if (event) emitEvent(event);
            return;
          }
          const waitingFor: WaitingFor = { kind: "signal", name: error.target, description: error.description };
          this.persistSuspension(run, waitingFor, now, emitEvent);
          return;
        }
        const dueAt = error.dueAt ?? now;
        if (dueAt <= now) {
          let event: EventRecord | undefined;
          this.store.transaction(() => {
            this.store.updateRun(runId, {
              status: "pending",
              waitingFor: null,
              leaseOwner: null,
              leaseExpiresAt: null,
              updatedAt: now,
            });
            event = this.store.addEvent(runId, "run.resumed", { workflow: run.workflow, reason: "timer_due" }, { createdAt: now });
          });
          if (event) emitEvent(event);
          return;
        }
        const waitingFor: WaitingFor = { kind: "timer", dueAt, seq: error.seq ?? 0 };
        this.persistSuspension(run, waitingFor, now, emitEvent);
        return;
      }

      if (error instanceof CancelledError || controller.signal.aborted || error instanceof NonDeterminismError) {
        const cancelled =
          error instanceof CancelledError ||
          (controller.signal.aborted && !(controller.signal.reason instanceof NonDeterminismError));
        if (error instanceof NonDeterminismError) {
          this.persistFailure(run, error, emitEvent);
          return;
        }
        if (cancelled) {
          const reason =
            error instanceof CancelledError
              ? error.message
              : controller.signal.reason instanceof CancelledError
                ? controller.signal.reason.message
                : "Run was cancelled.";
          this.persistCancellation(run, reason, emitEvent);
          return;
        }
      }

      this.persistFailure(run, error, emitEvent);
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** Release an interrupted run back to pending so any worker can immediately replay it. */
  private releaseInterruptedRun(runId: string, emitEvent: (event: EventRecord) => void): void {
    const now = this.now();
    let event: EventRecord | undefined;
    this.store.transaction(() => {
      const latest = this.store.getRun(runId);
      if (!latest || isTerminalStatus(latest.status)) return;
      this.store.updateRun(runId, {
        status: "pending",
        waitingFor: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      event = this.store.addEvent(runId, "run.released", { reason: "worker_stopped" }, { createdAt: now });
    });
    if (event) emitEvent(event);
  }

  private persistSuspension(run: RunRecord, waitingFor: WaitingFor, now: number, emitEvent: (event: EventRecord) => void): void {
    let event: EventRecord | undefined;
    this.store.transaction(() => {
      this.store.updateRun(run.id, {
        status: "waiting",
        waitingFor,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      event = this.store.addEvent(
        run.id,
        "run.suspended",
        {
          kind: waitingFor.kind,
          name: waitingFor.kind === "signal" ? waitingFor.name : "sleep",
          dueAt: waitingFor.kind === "timer" ? waitingFor.dueAt : undefined,
          seq: waitingFor.kind === "timer" ? waitingFor.seq : undefined,
          description: waitingFor.kind === "signal" ? waitingFor.description : undefined,
        },
        { createdAt: now },
      );
    });
    if (event) emitEvent(event);
  }

  private persistCancellation(run: RunRecord, reason: string, emitEvent: (event: EventRecord) => void): void {
    const now = this.now();
    const error = new CancelledError(reason);
    let event: EventRecord | undefined;
    this.store.transaction(() => {
      const latest = this.store.getRun(run.id);
      if (latest && isTerminalStatus(latest.status)) return;
      this.store.updateRun(run.id, {
        status: "cancelled",
        cancelRequested: true,
        waitingFor: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        error: serializeError(error),
        finishedAt: now,
        updatedAt: now,
      });
      event = this.store.addEvent(run.id, "run.cancelled", { reason }, { key: "run.finished", createdAt: now });
    });
    if (event) emitEvent(event);
  }

  private persistFailure(run: RunRecord, error: unknown, emitEvent: (event: EventRecord) => void): void {
    const now = this.now();
    const serialized = serializeError(error);
    let event: EventRecord | undefined;
    this.store.transaction(() => {
      this.store.updateRun(run.id, {
        status: "failed",
        error: serialized,
        waitingFor: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: now,
        updatedAt: now,
      });
      event = this.store.addEvent(run.id, "run.failed", { error: serialized }, { key: "run.finished", createdAt: now });
    });
    if (event) emitEvent(event);
  }
}
