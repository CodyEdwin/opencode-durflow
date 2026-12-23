import { createHash } from "node:crypto";
import {
  CancelledError,
  DurflowError,
  NonDeterminismError,
  RuntimeStoppedError,
  StepTimeoutError,
  SuspendError,
  deserializeError,
  isRetryableError,
  serializeError,
} from "./errors.js";
import type { DurflowStore } from "./store.js";
import type { EventRecord, OperationKind, OperationRecord, RunRecord } from "./types.js";
import type { DurflowHost } from "../host/types.js";
import type { AgentTranscript } from "../host/transcript.js";
import { modelRefToString } from "../host/types.js";
import type {
  AgentOptions,
  AgentResult,
  GenerateOptions,
  GenerateResult,
  RetryOptions,
  RunInfo,
  SignalOptions,
  StepContext,
  StepHandler,
  WorkflowContext,
} from "../workflows/types.js";
import {
  isLifecycleRunId,
  normalizeLifecycleStartOptions,
  normalizeLifecycleWaitOptions,
  type LifecycleBridge,
  type LifecycleContext,
  type LifecycleStartOptions,
  type LifecycleStartResult,
  type LifecycleWaitOptions,
  type LifecycleWaitResult,
} from "../integrations/lifecycle.js";

const AGENT_PROGRESS_VERSION = 1;
const DEFAULT_TRANSCRIPT_POLL_MS = 250;

interface AgentProgress {
  v?: typeof AGENT_PROGRESS_VERSION;
  sessionID?: string;
  promptID?: string;
  promptSent?: boolean;
}

interface LifecycleStartProgress {
  v?: number;
  sessionID?: string;
  runId?: string;
}

interface LifecycleWaitProgress {
  v?: number;
  startedAt?: number;
  runId?: string;
  sessionID?: string;
  lastStatus?: string;
  lastPhase?: string;
}

export interface RunContextServices {
  run: RunRecord;
  store: DurflowStore;
  host: DurflowHost;
  now: () => number;
  signal: AbortSignal;
  emitEvent: (event: EventRecord) => void;
  lifecycle?: LifecycleBridge;
  transcriptPollIntervalMs?: number;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function normalizeError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Deterministic, schema-valid OpenCode message id for an agent step's prompt. */
export function stablePromptID(runId: string, seq: number): string {
  const digest = createHash("sha256").update(`${runId}:${seq}`).digest("hex").slice(0, 26);
  return `msg_${digest}`;
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof RuntimeStoppedError) return signal.reason;
  if (signal.reason instanceof CancelledError) return signal.reason;
  if (typeof signal.reason === "string" && signal.reason) return new CancelledError(signal.reason);
  return new CancelledError("Run was cancelled.");
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal.aborted) return Promise.reject(abortError(signal));
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function assertJsonSerializable(value: unknown, label: string): void {
  try {
    JSON.stringify(value === undefined ? null : value);
  } catch (error) {
    throw new DurflowError(`${label} is not JSON serializable: ${normalizeError(error).message}`, {
      code: "serialization_error",
      retryable: false,
      cause: error,
    });
  }
}

/**
 * Implementation of WorkflowContext. One instance exists per execution attempt
 * of a workflow; replay walks the journal by monotonically increasing op seq.
 */
export class RunContext implements WorkflowContext {
  readonly run: RunInfo;
  readonly lifecycle: LifecycleContext;
  private readonly record: RunRecord;
  private readonly store: DurflowStore;
  private readonly host: DurflowHost;
  private readonly lifecycleBridge: LifecycleBridge | undefined;
  private readonly transcriptPollIntervalMs: number;
  private readonly now: () => number;
  private readonly runSignal: AbortSignal;
  private readonly emitEvent: (event: EventRecord) => void;
  private readonly operations: Map<number, OperationRecord>;
  private seq = 0;
  private logCounter = 0;

  constructor(services: RunContextServices) {
    this.record = services.run;
    this.store = services.store;
    this.host = services.host;
    this.lifecycleBridge = services.lifecycle;
    this.transcriptPollIntervalMs =
      typeof services.transcriptPollIntervalMs === "number" && Number.isFinite(services.transcriptPollIntervalMs)
        ? Math.max(25, Math.min(10_000, Math.trunc(services.transcriptPollIntervalMs)))
        : DEFAULT_TRANSCRIPT_POLL_MS;
    this.now = services.now;
    this.runSignal = services.signal;
    this.emitEvent = services.emitEvent;
    this.operations = new Map(services.store.listOps(services.run.id).map((op) => [op.seq, op]));
    this.run = {
      id: services.run.id,
      workflow: services.run.workflow,
      input: services.run.input,
      metadata: services.run.metadata,
    };
    this.lifecycle = {
      list: async () => (this.lifecycleBridge ? this.lifecycleBridge.list() : []),
      get: async (runId: string) => (this.lifecycleBridge ? this.lifecycleBridge.get(runId) : undefined),
      start: (options: LifecycleStartOptions) => this.startLifecycle(options),
      wait: (runId: string, options?: LifecycleWaitOptions) => this.waitLifecycle(runId, options),
    };
  }

  get cancelled(): boolean {
    if (this.runSignal.aborted) return true;
    const fresh = this.store.getRun(this.record.id);
    return Boolean(fresh?.cancelRequested || fresh?.status === "cancelled");
  }

  throwIfCancelled(): void {
    if (this.runSignal.aborted) throw abortError(this.runSignal);
    const fresh = this.store.getRun(this.record.id);
    if (fresh?.cancelRequested) {
      const message = fresh.status === "cancelled" && fresh.error?.message ? fresh.error.message : "Run was cancelled.";
      throw new CancelledError(message);
    }
  }

  private nextSeq(): number {
    return this.seq++;
  }

  private emitAddEvent(
    type: string,
    data?: unknown,
    options: { key?: string; createdAt?: number } = {},
  ): EventRecord | undefined {
    const event = this.store.addEvent(this.record.id, type, data, {
      key: options.key,
      createdAt: options.createdAt ?? this.now(),
    });
    if (event) this.emitEvent(event);
    return event;
  }

  private touchCurrentSeq(seq: number, now: number): void {
    const next = Math.max(this.record.currentSeq, seq + 1);
    if (next !== this.record.currentSeq) {
      this.record.currentSeq = next;
      this.store.updateRun(this.record.id, { currentSeq: next, updatedAt: now });
    }
  }

  private verifyHistory(existing: OperationRecord, kind: OperationKind, name: string): void {
    if (existing.kind !== kind || existing.name !== name) {
      throw new NonDeterminismError(
        `Workflow history mismatch at operation #${existing.seq} of run ${this.record.id}: ` +
          `history recorded ${existing.kind} "${existing.name}" but replay requested ${kind} "${name}". ` +
          "Workflow code must remain deterministic for existing runs; start a new run after changing workflow logic.",
      );
    }
  }

  private persistOp(op: OperationRecord): OperationRecord {
    this.operations.set(op.seq, op);
    return op;
  }

  private async runHandler<T, P = unknown>(params: {
    kind: OperationKind;
    name: string;
    handler: StepHandler<T, P>;
    options?: RetryOptions;
    seq: number;
    op: OperationRecord;
    /** True when the operation was already running in history before this execution (crash recovery). */
    inFlightBefore: boolean;
  }): Promise<T> {
    const { kind, name, handler, seq, inFlightBefore } = params;
    let op = params.op;
    const maxAttempts = Math.max(1, Math.trunc(clampNumber(params.options?.retries, 0, 0, 100) + 1));
    // One extra physical attempt is allowed when recovering an operation that
    // was in-flight when a worker died (its outcome was never recorded).
    const physicalCap = maxAttempts + (inFlightBefore ? 1 : 0);
    const retryDelayMs = clampNumber(params.options?.retryDelayMs, 200, 0, 3_600_000);
    const backoffFactor = clampNumber(params.options?.backoffFactor, 2, 1, 100);
    const maxRetryDelayMs = clampNumber(params.options?.maxRetryDelayMs, 30_000, 0, 3_600_000);
    const timeoutMs =
      typeof params.options?.timeoutMs === "number" && params.options.timeoutMs > 0 ? params.options.timeoutMs : undefined;

    let attempts = op.attempts;
    if (attempts >= physicalCap) {
      const error = new DurflowError(
        `Step "${name}" exhausted its ${maxAttempts} attempt(s) after worker interruptions without recording an outcome.`,
        { code: "step_attempts_exhausted", retryable: false },
      );
      const now = this.now();
      this.store.transaction(() => {
        const failed = this.store.updateOp(this.record.id, seq, {
          status: "failed",
          error: serializeError(error),
          completedAt: now,
          updatedAt: now,
        });
        if (failed) this.persistOp(failed);
        this.emitAddEvent("step.failed", {
          seq,
          kind,
          name,
          attempts,
          error: serializeError(error),
        });
      });
      throw error;
    }

    for (;;) {
      this.throwIfCancelled();
      attempts += 1;
      const attemptNow = this.now();
      const startedAt = op.startedAt ?? attemptNow;
      const attemptStartedMs = Date.now();
      const updatedAttempt = this.store.updateOp(this.record.id, seq, {
        status: "running",
        attempts,
        error: null,
        startedAt,
        updatedAt: attemptNow,
      });
      op = updatedAttempt ?? { ...op, status: "running", attempts, startedAt, updatedAt: attemptNow };
      this.persistOp(op);
      this.emitAddEvent("step.started", { seq, kind, name, attempt: attempts });

      const attemptController = new AbortController();
      let timedOut = false;
      const onParentAbort = () => {
        attemptController.abort(abortError(this.runSignal));
      };
      if (this.runSignal.aborted) onParentAbort();
      else this.runSignal.addEventListener("abort", onParentAbort, { once: true });

      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      let abortReject: ((error: Error) => void) | undefined;

      const stepContext: StepContext<P> = {
        runId: this.record.id,
        seq,
        name,
        attempt: attempts,
        signal: attemptController.signal,
        progress: op.progress as P | undefined,
        checkpoint: async (progress: P) => {
          this.throwIfCancelled();
          const checkpointNow = this.now();
          const saved = this.store.updateOp(this.record.id, seq, {
            progress,
            updatedAt: checkpointNow,
          });
          if (saved) this.persistOp(saved);
        },
      };

      let work: Promise<T>;
      try {
        work = Promise.resolve(handler(stepContext));
      } catch (error) {
        work = Promise.reject(error);
      }
      // Prevent unhandled rejections if the race below rejects first.
      work.catch(() => undefined);

      try {
        const racers: Array<Promise<T>> = [work];
        if (timeoutMs !== undefined) {
          racers.push(
            new Promise<T>((_, reject) => {
              timeoutTimer = setTimeout(() => {
                timedOut = true;
                attemptController.abort(new StepTimeoutError(name, timeoutMs));
                reject(new StepTimeoutError(name, timeoutMs));
              }, timeoutMs);
            }),
          );
        }
        const abortPromise = new Promise<T>((_, reject) => {
          abortReject = reject;
        });
        const onAttemptAbort = () => {
          const reason = attemptController.signal.reason;
          if (reason instanceof StepTimeoutError) abortReject?.(reason);
          else abortReject?.(abortError(this.runSignal));
        };
        if (attemptController.signal.aborted) onAttemptAbort();
        else attemptController.signal.addEventListener("abort", onAttemptAbort, { once: true });
        racers.push(abortPromise);

        const result = await Promise.race(racers);
        assertJsonSerializable(result, `Result of step "${name}"`);

        const doneNow = this.now();
        const durationMs = Date.now() - attemptStartedMs;
        let completed: OperationRecord | undefined;
        this.store.transaction(() => {
          completed = this.store.updateOp(this.record.id, seq, {
            status: "completed",
            result,
            error: null,
            completedAt: doneNow,
            updatedAt: doneNow,
          });
          this.touchCurrentSeq(seq, doneNow);
          this.emitAddEvent(
            "step.completed",
            { seq, kind, name, attempts, durationMs },
            { key: `op.completed:${seq}`, createdAt: doneNow },
          );
        });
        if (completed) this.persistOp(completed);
        return result;
      } catch (caught) {
        let error = normalizeError(caught);
        if (this.runSignal.aborted) {
          throw abortError(this.runSignal);
        }
        if (timedOut && error.name === "AbortError") {
          error = new StepTimeoutError(name, timeoutMs ?? 0);
        }
        if (error instanceof CancelledError) throw error;
        if (error instanceof RuntimeStoppedError) throw error;
        if (error instanceof SuspendError) throw error;

        const canRetry = attempts < physicalCap && isRetryableError(error);
        if (!canRetry) {
          const failedNow = this.now();
          this.store.transaction(() => {
            const failed = this.store.updateOp(this.record.id, seq, {
              status: "failed",
              error: serializeError(error),
              completedAt: failedNow,
              updatedAt: failedNow,
            });
            if (failed) this.persistOp(failed);
            this.emitAddEvent(
              "step.failed",
              { seq, kind, name, attempts, error: serializeError(error) },
              { key: `op.failed:${seq}:${attempts}` },
            );
          });
          throw error;
        }

        const delayMs = Math.min(maxRetryDelayMs, Math.round(retryDelayMs * backoffFactor ** (attempts - 1)));
        this.emitAddEvent("step.retrying", {
          seq,
          kind,
          name,
          attempt: attempts,
          delayMs,
          error: serializeError(error),
        });
        await waitWithAbort(delayMs, this.runSignal);
      } finally {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        this.runSignal.removeEventListener("abort", onParentAbort);
      }
    }
  }

  async step<T, P = unknown>(name: string, handler: StepHandler<T, P>, options?: RetryOptions): Promise<T> {
    if (typeof name !== "string" || !name.trim()) {
      throw new DurflowError("step(name, fn) requires a non-empty step name.", { code: "invalid_step" });
    }
    if (typeof handler !== "function") {
      throw new DurflowError(`step("${name}") requires a handler function.`, { code: "invalid_step" });
    }
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    const inFlightBefore = existing?.status === "running";
    let op: OperationRecord;
    if (existing) {
      this.verifyHistory(existing, "step", name);
      if (existing.status === "completed") return existing.result as T;
      if (existing.status === "failed") throw deserializeError(existing.error);
      op = existing;
    } else {
      const now = this.now();
      op = {
        runId: this.record.id,
        seq,
        kind: "step",
        name,
        status: "running",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.store.transaction(() => {
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
      });
      this.persistOp(op);
    }
    return this.runHandler<T, P>({ kind: "step", name, handler, options, seq, op, inFlightBefore });
  }

  async generate(input: GenerateOptions | string): Promise<GenerateResult> {
    const options: GenerateOptions = typeof input === "string" ? { prompt: input } : input;
    if (!options || typeof options.prompt !== "string") {
      throw new DurflowError("generate() requires a prompt string.", { code: "invalid_generate" });
    }
    const stepName = typeof options.stepName === "string" && options.stepName.trim() ? options.stepName.trim() : "generate";
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    const inFlightBefore = existing?.status === "running";
    let op: OperationRecord;
    if (existing) {
      this.verifyHistory(existing, "generate", stepName);
      if (existing.status === "completed") return existing.result as GenerateResult;
      if (existing.status === "failed") throw deserializeError(existing.error);
      op = existing;
    } else {
      const now = this.now();
      op = {
        runId: this.record.id,
        seq,
        kind: "generate",
        name: stepName,
        status: "running",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.store.transaction(() => {
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
      });
      this.persistOp(op);
    }
    const handler: StepHandler<GenerateResult> = async ({ signal }) => {
      const model = await this.host.resolveModel(options.model);
      const prompt = options.system ? `${options.system}\n\n${options.prompt}` : options.prompt;
      const generated = await this.host.generateText({ prompt, model, signal });
      if (!generated || typeof generated.text !== "string") {
        throw new DurflowError("Host generateText returned an invalid result.", { code: "invalid_host_result" });
      }
      const result: GenerateResult = { text: generated.text };
      const modelString = modelRefToString(model);
      if (model) result.modelRef = model;
      if (modelString) result.model = modelString;
      return result;
    };
    return this.runHandler<GenerateResult>({
      kind: "generate",
      name: stepName,
      handler,
      seq,
      op,
      inFlightBefore,
      options: {
        retries: options.retries ?? 2,
        retryDelayMs: options.retryDelayMs ?? 400,
        timeoutMs: options.timeoutMs,
      },
    });
  }

  async agent(input: AgentOptions | string): Promise<AgentResult> {
    const options: AgentOptions = typeof input === "string" ? { prompt: input } : input;
    if (!options || typeof options.prompt !== "string" || !options.prompt.trim()) {
      throw new DurflowError("agent() requires a non-empty prompt.", { code: "invalid_agent" });
    }
    const stepName = typeof options.stepName === "string" && options.stepName.trim() ? options.stepName.trim() : "agent";
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    const inFlightBefore = existing?.status === "running";
    let op: OperationRecord;
    if (existing) {
      this.verifyHistory(existing, "agent", stepName);
      if (existing.status === "completed") return existing.result as AgentResult;
      if (existing.status === "failed") throw deserializeError(existing.error);
      op = existing;
    } else {
      const now = this.now();
      op = {
        runId: this.record.id,
        seq,
        kind: "agent",
        name: stepName,
        status: "running",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.store.transaction(() => {
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
      });
      this.persistOp(op);
    }

    const handler: StepHandler<AgentResult, AgentProgress> = async ({ signal, progress, checkpoint }) => {
      let state: AgentProgress = progress && typeof progress === "object" ? { ...progress } : {};
      if (!state.sessionID) {
        const model = await this.host.resolveModel(options.model);
        const created = await this.host.createSession({
          title: options.title ?? `Durflow ${this.record.id} step ${seq}`,
          agent: options.agent ?? "general",
          model,
          permissions: options.permissions,
          metadata: {
            durflow: true,
            durflowRunId: this.record.id,
            durflowWorkflow: this.record.workflow,
            durflowStepSeq: seq,
          },
        });
        if (!created?.sessionID) {
          throw new DurflowError("Host createSession did not return a session id.", { code: "invalid_host_result" });
        }
        state = { ...state, v: AGENT_PROGRESS_VERSION, sessionID: created.sessionID };
        await checkpoint(state);
      }
      const sessionID = state.sessionID;
      if (!sessionID) throw new DurflowError("Agent step is missing its session id.", { code: "invalid_agent_progress" });
      const promptID = state.promptID ?? stablePromptID(this.record.id, seq);
      if (!state.promptID) {
        state = { ...state, promptID };
        await checkpoint(state);
      }
      if (!state.promptSent) {
        await this.host.promptSession({ sessionID, id: promptID, text: options.prompt });
        state = { ...state, promptSent: true };
        await checkpoint(state);
      }

      // Poll the session chat while the agent works so the dashboard/CLI can
      // watch reasoning, text and tool calls live; snapshots are journaled in
      // SQLite (best effort) and never affect the step outcome.
      const readTranscript = this.host.readSessionTranscript?.bind(this.host);
      let lastTranscriptJson = "";
      const saveTranscriptIfChanged = async (active: boolean): Promise<void> => {
        if (!readTranscript) return;
        try {
          const transcript = await readTranscript(sessionID, { active });
          if (!transcript || !Array.isArray(transcript.messages)) return;
          const serialized = JSON.stringify(transcript);
          if (serialized === lastTranscriptJson) return;
          lastTranscriptJson = serialized;
          this.saveTranscriptSnapshot(seq, sessionID, transcript);
        } catch {
          // Context may be temporarily unavailable; keep waiting for the agent.
        }
      };
      let poller: Promise<void> | undefined;
      const pollController = new AbortController();
      if (readTranscript) {
        await saveTranscriptIfChanged(true);
        const pollSignal = pollController.signal;
        const onParentAbort = () => pollController.abort();
        if (signal.aborted) pollController.abort();
        else signal.addEventListener("abort", onParentAbort, { once: true });
        poller = (async () => {
          while (!pollSignal.aborted) {
            try {
              await waitWithAbort(this.transcriptPollIntervalMs, pollSignal);
            } catch {
              break;
            }
            if (pollSignal.aborted) break;
            await saveTranscriptIfChanged(true);
          }
          signal.removeEventListener("abort", onParentAbort);
        })();
      }
      try {
        await this.host.waitSession(sessionID, signal);
      } finally {
        pollController.abort();
        if (poller) await poller.catch(() => undefined);
        await saveTranscriptIfChanged(false);
      }
      this.throwIfCancelled();
      const result = await this.host.readSessionResult(sessionID);
      if (!result || typeof result.text !== "string") {
        throw new DurflowError("Host readSessionResult returned an invalid result.", { code: "invalid_host_result" });
      }
      return {
        ...result,
        sessionID: result.sessionID || sessionID,
      };
    };

    return this.runHandler<AgentResult, AgentProgress>({
      kind: "agent",
      name: stepName,
      handler,
      seq,
      op,
      inFlightBefore,
      options: {
        retries: options.retries ?? 1,
        retryDelayMs: options.retryDelayMs ?? 750,
        timeoutMs: options.timeoutMs,
      },
    });
  }

  /** Persist a best-effort chat transcript snapshot for an operation (never breaks execution). */
  private saveTranscriptSnapshot(seq: number, sessionID: string, transcript: AgentTranscript): void {
    try {
      this.store.saveTranscript(this.record.id, seq, sessionID, { ...transcript, sessionID: transcript.sessionID || sessionID }, this.now());
    } catch {
      // Transcript snapshots are observability only; never fail an agent step for them.
    }
  }

  /** Durable opencode-lifecycle start (checkpoints sessionID before RPC and runId after). */
  private async startLifecycle(options: LifecycleStartOptions): Promise<LifecycleStartResult> {
    const normalized = normalizeLifecycleStartOptions(options);
    const name = "lifecycle.start";
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    const inFlightBefore = existing?.status === "running";
    let op: OperationRecord;
    if (existing) {
      this.verifyHistory(existing, "lifecycle", name);
      if (existing.status === "completed") return existing.result as LifecycleStartResult;
      if (existing.status === "failed") throw deserializeError(existing.error);
      op = existing;
    } else {
      const now = this.now();
      op = {
        runId: this.record.id,
        seq,
        kind: "lifecycle",
        name,
        status: "running",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.store.transaction(() => {
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
      });
      this.persistOp(op);
    }

    const handler: StepHandler<LifecycleStartResult, LifecycleStartProgress> = async ({ signal, progress, checkpoint }) => {
      const bridge = this.lifecycleBridge;
      if (!bridge || !bridge.canStart || typeof bridge.createSession !== "function" || typeof bridge.startRun !== "function") {
        throw new DurflowError(
          "Lifecycle integration is not available for starting runs. Enable opencode-lifecycle >= 0.3.0 alongside Durflow and restart OpenCode. Listing and inspecting existing Lifecycle runs still works read-only.",
          { code: "lifecycle_unavailable", retryable: false },
        );
      }
      let state: LifecycleStartProgress = progress && typeof progress === "object" ? { ...progress } : {};
      if (state.runId && state.sessionID) {
        const detail = bridge.get(state.runId);
        if (detail) {
          return {
            runId: state.runId,
            sessionID: state.sessionID,
            run: detail.summary,
            message: "Lifecycle run was already started (recovered from checkpoint).",
            existing: true,
          };
        }
      }
      let sessionID = state.sessionID;
      if (!sessionID) {
        const title = normalized.title ? `Lifecycle: ${normalized.title}` : `Lifecycle: ${normalized.goal.replace(/\s+/g, " ").slice(0, 60)}`;
        const created = await bridge.createSession({
          title,
          agent: normalized.autonomy === "guided" ? undefined : "lifecycle-autopilot",
        });
        if (!created || !created.sessionID) {
          throw new DurflowError("Lifecycle createSession did not return a session id.", { code: "lifecycle_error", retryable: false });
        }
        sessionID = created.sessionID;
        state = { ...state, v: 1, sessionID };
        await checkpoint(state);
      }
      if (signal.aborted) throw abortError(this.runSignal);
      const started = await bridge.startRun({
        sessionID,
        goal: normalized.goal,
        target: normalized.target,
        autonomy: normalized.autonomy,
        title: normalized.title,
      });
      state = { ...state, v: 1, sessionID, runId: started.runId };
      await checkpoint(state);
      return { ...started, sessionID };
    };

    return this.runHandler<LifecycleStartResult, LifecycleStartProgress>({
      kind: "lifecycle",
      name,
      handler,
      seq,
      op,
      inFlightBefore,
      options: { retries: 1, retryDelayMs: 500 },
    });
  }

  /** Durable wait for a lifecycle run to reach a stop status (or timeout). */
  private async waitLifecycle(runId: string, options?: LifecycleWaitOptions): Promise<LifecycleWaitResult> {
    if (!isLifecycleRunId(runId)) {
      throw new DurflowError("lifecycle.wait requires a valid lifecycle run id.", { code: "lifecycle_invalid", retryable: false });
    }
    const waitOptions = normalizeLifecycleWaitOptions(options);
    const name = "lifecycle.wait";
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    const inFlightBefore = existing?.status === "running";
    let op: OperationRecord;
    if (existing) {
      this.verifyHistory(existing, "lifecycle", name);
      if (existing.status === "completed") return existing.result as LifecycleWaitResult;
      if (existing.status === "failed") throw deserializeError(existing.error);
      op = existing;
    } else {
      const now = this.now();
      op = {
        runId: this.record.id,
        seq,
        kind: "lifecycle",
        name,
        status: "running",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.store.transaction(() => {
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
      });
      this.persistOp(op);
    }

    const handler: StepHandler<LifecycleWaitResult, LifecycleWaitProgress> = async ({ signal, progress, checkpoint }) => {
      const bridge = this.lifecycleBridge;
      if (!bridge) {
        throw new DurflowError("Lifecycle integration is not configured.", { code: "lifecycle_unavailable", retryable: false });
      }
      let state: LifecycleWaitProgress =
        progress && typeof progress === "object" && typeof progress.startedAt === "number"
          ? { ...progress }
          : { v: 1, startedAt: Date.now() };
      if (!progress || progress.v !== 1) await checkpoint(state);
      const deadline = waitOptions.timeoutMs > 0 ? state.startedAt! + waitOptions.timeoutMs : undefined;
      for (;;) {
        if (signal.aborted) throw abortError(this.runSignal);
        const detail = bridge.get(runId);
        if (!detail) {
          throw new DurflowError(`Lifecycle run "${runId}" was not found.`, { code: "lifecycle_not_found", retryable: false });
        }
        const { status, phase } = detail.summary;
        const observedRunId = detail.summary.id || detail.run.id;
        const observedSessionID =
          (typeof detail.run.sessionID === "string" && detail.run.sessionID) ||
          (typeof detail.summary.sessionID === "string" && detail.summary.sessionID) ||
          state.sessionID;
        if (state.lastStatus !== status || state.lastPhase !== phase || state.runId !== observedRunId || state.sessionID !== observedSessionID) {
          state = {
            ...state,
            runId: observedRunId,
            ...(observedSessionID ? { sessionID: observedSessionID } : {}),
            lastStatus: status,
            lastPhase: phase,
          };
          await checkpoint(state);
        }
        if (waitOptions.stopOn.includes(status)) return { detail, timedOut: false };
        const now = Date.now();
        if (deadline !== undefined && now >= deadline) return { detail, timedOut: true };
        const remaining = deadline !== undefined ? Math.max(1, deadline - now) : waitOptions.pollIntervalMs;
        await waitWithAbort(Math.min(waitOptions.pollIntervalMs, remaining), signal);
      }
    };

    return this.runHandler<LifecycleWaitResult, LifecycleWaitProgress>({
      kind: "lifecycle",
      name,
      handler,
      seq,
      op,
      inFlightBefore,
      options: { retries: 0 },
    });
  }

  async sleep(msOrDate: number | Date): Promise<number> {
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    if (existing) {
      this.verifyHistory(existing, "sleep", "sleep");
      if (existing.status === "completed") return Number(existing.result);
      if (existing.status === "failed") throw deserializeError(existing.error);
    }
    const now = this.now();
    if (!existing) {
      let wakeAt: number;
      if (typeof msOrDate === "number") {
        if (!Number.isFinite(msOrDate)) {
          throw new DurflowError("sleep(ms) requires a finite number of milliseconds.", { code: "invalid_sleep" });
        }
        wakeAt = now + Math.max(0, Math.trunc(msOrDate));
      } else if (msOrDate instanceof Date) {
        wakeAt = msOrDate.getTime();
        if (!Number.isFinite(wakeAt)) {
          throw new DurflowError("sleep(date) requires a valid Date.", { code: "invalid_sleep" });
        }
      } else {
        throw new DurflowError("sleep() expects milliseconds or a Date.", { code: "invalid_sleep" });
      }
      const op: OperationRecord = {
        runId: this.record.id,
        seq,
        kind: "sleep",
        name: "sleep",
        status: "running",
        attempts: 1,
        wakeAt,
        createdAt: now,
        updatedAt: now,
        startedAt: now,
      };
      if (wakeAt <= now) {
        const completed: OperationRecord = {
          ...op,
          status: "completed",
          result: wakeAt,
          completedAt: now,
        };
        this.store.transaction(() => {
          this.store.insertOp(op);
          this.touchCurrentSeq(seq, now);
          this.store.updateOp(this.record.id, seq, {
            status: "completed",
            result: wakeAt,
            completedAt: now,
            updatedAt: now,
          });
          this.emitAddEvent("timer.scheduled", { seq, wakeAt }, { key: `op.timer:${seq}`, createdAt: now });
          this.emitAddEvent("timer.fired", { seq, wakeAt }, { key: `op.completed:${seq}`, createdAt: now });
        });
        this.persistOp(completed);
        return wakeAt;
      }
      this.store.transaction(() => {
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
        this.emitAddEvent("timer.scheduled", { seq, wakeAt }, { key: `op.timer:${seq}`, createdAt: now });
      });
      this.persistOp(op);
      throw new SuspendError("timer", String(seq), { dueAt: wakeAt, seq });
    }

    // Existing running sleep operation (replay after timer suspension or crash).
    const wakeAt = existing.wakeAt ?? now;
    if (wakeAt <= now) {
      let completed: OperationRecord | undefined;
      this.store.transaction(() => {
        completed = this.store.updateOp(this.record.id, seq, {
          status: "completed",
          result: wakeAt,
          completedAt: now,
          updatedAt: now,
        });
        this.emitAddEvent("timer.fired", { seq, wakeAt }, { key: `op.completed:${seq}`, createdAt: now });
      });
      if (completed) this.persistOp(completed);
      return wakeAt;
    }
    throw new SuspendError("timer", String(seq), { dueAt: wakeAt, seq });
  }

  async signal<T = unknown>(name: string, options: SignalOptions = {}): Promise<T> {
    if (typeof name !== "string" || !name.trim()) {
      throw new DurflowError("signal(name) requires a non-empty signal name.", { code: "invalid_signal" });
    }
    this.throwIfCancelled();
    const seq = this.nextSeq();
    const existing = this.operations.get(seq);
    if (existing) {
      this.verifyHistory(existing, "signal", name);
      if (existing.status === "completed") return existing.result as T;
      if (existing.status === "failed") throw deserializeError(existing.error);
    }
    const now = this.now();

    if (!existing) {
      let creation: { event?: EventRecord; op?: OperationRecord; payload?: unknown } = {};
      creation = this.store.transaction(() => {
        const consumed = this.store.consumeNextSignal(this.record.id, name, seq, now);
        if (consumed) {
          const op: OperationRecord = {
            runId: this.record.id,
            seq,
            kind: "signal",
            name,
            status: "completed",
            attempts: 0,
            result: consumed.payload,
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            completedAt: now,
          };
          this.store.insertOp(op);
          this.touchCurrentSeq(seq, now);
          const event = this.store.addEvent(
            this.record.id,
            "signal.consumed",
            { seq, name, signalId: consumed.id },
            { key: `op.completed:${seq}`, createdAt: now },
          );
          return { op, event, payload: consumed.payload };
        }
        const op: OperationRecord = {
          runId: this.record.id,
          seq,
          kind: "signal",
          name,
          status: "running",
          attempts: 0,
          createdAt: now,
          updatedAt: now,
          startedAt: now,
        };
        this.store.insertOp(op);
        this.touchCurrentSeq(seq, now);
        const event = this.store.addEvent(
          this.record.id,
          "signal.waiting",
          { seq, name, description: options.description },
          { key: `op.waiting:${seq}`, createdAt: now },
        );
        return { op, event };
      });
      if (creation.op) this.persistOp(creation.op);
      if (creation.event) this.emitEvent(creation.event);
      if (creation.op?.status === "completed") return creation.op.result as T;
      throw new SuspendError("signal", name, { seq, description: options.description });
    }

    // Existing running signal wait: check whether a signal has arrived.
    let outcome: { op?: OperationRecord; event?: EventRecord; payload?: unknown } = {};
    outcome = this.store.transaction(() => {
      const consumed = this.store.consumeNextSignal(this.record.id, name, seq, now);
      if (!consumed) return {};
      const op = this.store.updateOp(this.record.id, seq, {
        status: "completed",
        result: consumed.payload,
        completedAt: now,
        updatedAt: now,
      });
      const event = this.store.addEvent(
        this.record.id,
        "signal.consumed",
        { seq, name, signalId: consumed.id },
        { key: `op.completed:${seq}`, createdAt: now },
      );
      return { op: op ?? undefined, event: event ?? undefined, payload: consumed.payload };
    });
    if (outcome.op) this.persistOp(outcome.op);
    if (outcome.event) this.emitEvent(outcome.event);
    if (outcome.op?.status === "completed") return outcome.payload as T;
    throw new SuspendError("signal", name, { seq, description: options.description });
  }

  log(message: string, data?: unknown): void {
    // Keys are deterministic per execution: logs emitted before a suspension
    // are replayed with the same indices and therefore deduplicated.
    const key = `log:${this.logCounter++}`;
    this.emitAddEvent("log", { message, data }, { key });
  }
}
