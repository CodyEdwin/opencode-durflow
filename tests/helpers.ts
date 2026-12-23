import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AgentTranscript } from "../src/host/transcript.js";
import type {
  CreateAgentSessionRequest,
  DurflowHost,
  GenerateRequest,
  GenerateResult,
  HostAgentResult,
  ModelRef,
  ModelSpec,
  PromptSessionRequest,
} from "../src/host/types.js";
import { normalizeModelSpec } from "../src/host/types.js";
import { DurflowRuntime, type DurflowRuntimeOptions } from "../src/core/runtime.js";
import { DurflowStore } from "../src/core/store.js";
import type { OperationKind, OperationRecord, RunRecord, RunStatus, WaitingFor } from "../src/core/types.js";

export function tempDir(prefix = "opencode-durflow-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function tempProject(prefix = "opencode-durflow-project-"): string {
  const dir = tempDir(prefix);
  mkdirSync(join(dir, ".opencode"), { recursive: true });
  return dir;
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export class FakeClock {
  time: number;

  constructor(start = 1_700_000_000_000) {
    this.time = start;
  }

  now = (): number => this.time;

  advance(ms: number): void {
    this.time += ms;
  }
}

interface FakeSession {
  request: CreateAgentSessionRequest;
  prompts: PromptSessionRequest[];
  resultText?: string;
}

/** In-memory DurflowHost for deterministic engine/context tests. */
export class FakeHost implements DurflowHost {
  readonly name = "fake";
  defaultModel: ModelRef | undefined = { providerID: "opencode-go", id: "deepseek-v4.1-flash" };
  generateImpl?: (request: GenerateRequest) => Promise<GenerateResult> | GenerateResult;
  promptImpl?: (request: PromptSessionRequest) => Promise<void> | void;
  waitImpl?: (sessionID: string, signal?: AbortSignal) => Promise<void> | void;
  readImpl?: (sessionID: string) => Promise<HostAgentResult> | HostAgentResult;
  transcriptImpl?: (sessionID: string, options?: { active?: boolean }) => Promise<AgentTranscript> | AgentTranscript;
  transcript?: AgentTranscript;
  resolveImpl?: (spec?: ModelSpec) => Promise<ModelRef | undefined> | ModelRef | undefined;

  generateCalls: GenerateRequest[] = [];
  createCalls: CreateAgentSessionRequest[] = [];
  promptCalls: PromptSessionRequest[] = [];
  waitCalls: Array<{ sessionID: string; signal?: AbortSignal }> = [];
  readCalls: string[] = [];
  transcriptCalls: Array<{ sessionID: string; active?: boolean }> = [];
  deleteCalls: string[] = [];
  sessions = new Map<string, FakeSession>();
  private sessionCounter = 0;

  resetCalls(): void {
    this.generateCalls = [];
    this.createCalls = [];
    this.promptCalls = [];
    this.waitCalls = [];
    this.readCalls = [];
    this.transcriptCalls = [];
    this.deleteCalls = [];
  }

  setSessionResultText(sessionID: string, text: string): void {
    const session = this.sessions.get(sessionID);
    if (session) session.resultText = text;
  }

  resolveModel(spec?: ModelSpec): Promise<ModelRef | undefined> | ModelRef | undefined {
    if (this.resolveImpl) return this.resolveImpl(spec);
    if (spec !== undefined) return normalizeModelSpec(spec);
    return this.defaultModel;
  }

  async generateText(request: GenerateRequest): Promise<GenerateResult> {
    this.generateCalls.push(request);
    if (request.signal?.aborted) throw request.signal.reason ?? new Error("aborted");
    if (this.generateImpl) return await this.generateImpl(request);
    return { text: `generated: ${request.prompt}` };
  }

  async createSession(request: CreateAgentSessionRequest): Promise<{ sessionID: string }> {
    this.createCalls.push(request);
    this.sessionCounter += 1;
    const sessionID = `ses_${String(this.sessionCounter).padStart(4, "0")}`;
    this.sessions.set(sessionID, { request, prompts: [] });
    return { sessionID };
  }

  async promptSession(request: PromptSessionRequest): Promise<void> {
    this.promptCalls.push(request);
    if (this.promptImpl) {
      await this.promptImpl(request);
      const session = this.sessions.get(request.sessionID);
      if (session && !session.prompts.some((item) => item.id === request.id)) session.prompts.push(request);
      return;
    }
    const session = this.sessions.get(request.sessionID);
    if (!session) throw new Error(`FakeHost: unknown session ${request.sessionID}`);
    // OpenCode prompt ids are idempotent; emulate that.
    if (!session.prompts.some((item) => item.id === request.id)) session.prompts.push(request);
  }

  async waitSession(sessionID: string, signal?: AbortSignal): Promise<void> {
    this.waitCalls.push({ sessionID, signal });
    if (this.waitImpl) {
      await this.waitImpl(sessionID, signal);
      return;
    }
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
  }

  async readSessionResult(sessionID: string): Promise<HostAgentResult> {
    this.readCalls.push(sessionID);
    if (this.readImpl) return await this.readImpl(sessionID);
    const session = this.sessions.get(sessionID);
    if (!session) throw new Error(`FakeHost: unknown session ${sessionID}`);
    const lastPrompt = session.prompts[session.prompts.length - 1]?.text ?? "";
    const result: HostAgentResult = {
      text: session.resultText ?? `agent reply: ${lastPrompt}`,
      sessionID,
      messageID: "msg_fakeassistant",
      agent: session.request.agent ?? "general",
      model: session.request.model ? `${session.request.model.providerID}/${session.request.model.id}` : undefined,
      usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
    };
    return result;
  }

  async readSessionTranscript(sessionID: string, options: { active?: boolean } = {}): Promise<AgentTranscript> {
    this.transcriptCalls.push({ sessionID, active: options.active });
    if (this.transcriptImpl) return await this.transcriptImpl(sessionID, options);
    if (this.transcript) {
      return {
        ...this.transcript,
        sessionID,
        ...(options.active ? { status: "running" as const } : {}),
      };
    }
    throw new Error("FakeHost: no transcript configured");
  }

  async deleteSession(sessionID: string): Promise<void> {
    this.deleteCalls.push(sessionID);
    this.sessions.delete(sessionID);
  }
}

export interface TestEnv {
  directory: string;
  dbPath: string;
  clock: FakeClock;
  host: FakeHost;
  runtime: DurflowRuntime;
}

export function createTestRuntime(
  options: Partial<Omit<DurflowRuntimeOptions, "storePath" | "host" | "clock">> & {
    directory?: string;
    dbPath?: string;
    clock?: FakeClock;
    host?: FakeHost;
  } = {},
): TestEnv {
  const directory = options.directory ?? tempProject();
  const dbPath = options.dbPath ?? join(directory, ".opencode", "durflow", "test.db");
  const clock = options.clock ?? new FakeClock();
  const host = options.host ?? new FakeHost();
  const runtime = new DurflowRuntime({
    ...options,
    storePath: dbPath,
    host,
    clock: clock.now,
    pollIntervalMs: options.pollIntervalMs ?? 20,
    leaseMs: options.leaseMs ?? 1000,
    maxConcurrentRuns: options.maxConcurrentRuns ?? 4,
    instanceId: options.instanceId ?? "test-worker",
  });
  return { directory, dbPath, clock, host, runtime };
}

export async function waitFor<T>(
  fn: () => T | undefined | false | Promise<T | undefined | false>,
  options: { timeoutMs?: number; intervalMs?: number; message?: string } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 4000;
  const intervalMs = options.intervalMs ?? 15;
  const start = Date.now();
  let lastError: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(options.message ?? `waitFor timed out${lastError ? `: ${String(lastError)}` : ""}`);
}

export interface SeedHistoryOptions {
  id?: string;
  workflow: string;
  input?: unknown;
  status?: RunStatus;
  now?: number;
  startedAt?: number;
  leaseOwner?: string;
  leaseExpiresAt?: number;
  currentSeq?: number;
  waitFor?: WaitingFor;
  cancelRequested?: boolean;
  ops?: Array<Partial<OperationRecord> & { seq: number; kind?: OperationKind; name?: string }>;
}

/** Insert a run with a synthetic history (used to simulate crashed/paused workers). */
export function seedRun(store: DurflowStore, options: SeedHistoryOptions): RunRecord {
  const now = options.now ?? 1_700_000_000_000;
  const id = options.id ?? "run_seeded";
  const status = options.status ?? "running";
  const run: RunRecord = {
    id,
    workflow: options.workflow,
    input: options.input ?? null,
    status,
    waitingFor: options.waitFor,
    cancelRequested: options.cancelRequested ?? false,
    currentSeq: options.currentSeq ?? 0,
    createdAt: now,
    updatedAt: now,
    startedAt: options.startedAt,
    leaseOwner: options.leaseOwner,
    leaseExpiresAt: options.leaseExpiresAt,
  };
  store.transaction(() => {
    store.createRun(run);
    for (const partial of options.ops ?? []) {
      const kind = partial.kind ?? "step";
      const op: OperationRecord = {
        runId: id,
        seq: partial.seq,
        kind,
        name: partial.name ?? (kind === "sleep" ? "sleep" : `step-${partial.seq}`),
        status: partial.status ?? "running",
        attempts: partial.attempts ?? 0,
        result: partial.result,
        error: partial.error,
        progress: partial.progress,
        wakeAt: partial.wakeAt,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
        startedAt: partial.startedAt ?? now,
        completedAt: partial.completedAt,
      };
      store.insertOp(op);
    }
  });
  return run;
}

export function projectBasename(dir: string): string {
  return basename(dir) || "project";
}
