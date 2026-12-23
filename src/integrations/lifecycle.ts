import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";
import { DurflowError } from "../core/errors.js";
import { normalizeTranscript, type AgentTranscript } from "../host/transcript.js";

/**
 * Integration with the opencode-lifecycle plugin.
 *
 * Reading lifecycle runs works directly from its on-disk artifacts
 * (.opencode/lifecycle/runs/<id>/state.json by default), so the Durflow
 * dashboard/tool/CLI can surface Lifecycle runs even with lifecycle 0.2.x.
 * Starting a Lifecycle run requires the cross-plugin RPC contract registered
 * by opencode-lifecycle >= 0.3.0.
 */

export const LIFECYCLE_RPC_ID = "opencode-lifecycle";
export const LIFECYCLE_TARGETS = ["implemented", "released", "operated"] as const;
export const LIFECYCLE_AUTONOMIES = ["guided", "autopilot"] as const;
export const LIFECYCLE_RUN_STATUSES = ["active", "awaiting-approval", "paused", "blocked", "done", "abandoned"] as const;
export const LIFECYCLE_PHASES = ["plan", "build", "verify", "debug", "review", "release", "operate"] as const;
export const DEFAULT_LIFECYCLE_POLL_MS = 1000;
export const DEFAULT_LIFECYCLE_WAIT_TIMEOUT_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_LIFECYCLE_WAIT_STOP_ON = ["done", "abandoned", "blocked"] as const;

export type LifecycleTarget = (typeof LIFECYCLE_TARGETS)[number];
export type LifecycleAutonomy = (typeof LIFECYCLE_AUTONOMIES)[number];
export type LifecycleRunStatus = (typeof LIFECYCLE_RUN_STATUSES)[number];
export type LifecyclePhase = (typeof LIFECYCLE_PHASES)[number];

const LIFECYCLE_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const LIFECYCLE_DEFAULT_ARTIFACT_DIR = ".opencode/lifecycle";
const LIFECYCLE_ARTIFACT_NAMES = [
  "brief.md",
  "plan.md",
  "tasks.md",
  "decisions.md",
  "verification.md",
  "debug.md",
  "review.md",
  "release.md",
  "operate.md",
  "handoff.md",
];
const MAX_ARTIFACT_BYTES = 128 * 1024;

export interface LifecycleTask {
  id: string;
  title: string;
  status: string;
  detail?: string;
  criterionIDs?: string[];
  updatedAt?: string;
}

export interface LifecycleCriterion {
  id: string;
  text: string;
  status: string;
  evidence?: string;
  updatedAt?: string;
}

export interface LifecycleRunState {
  version?: number;
  id: string;
  title?: string;
  goal: string;
  target?: LifecycleTarget;
  autonomy?: LifecycleAutonomy;
  status: LifecycleRunStatus;
  statusReason?: string;
  phase: LifecyclePhase;
  directory?: string;
  sessionID?: string;
  brief?: string;
  planSummary?: string;
  createdAt?: string;
  updatedAt?: string;
  finishedAt?: string;
  approvals?: Record<string, unknown>;
  pendingApproval?: { gate?: string; since?: string; formID?: string };
  criteria?: LifecycleCriterion[];
  tasks?: LifecycleTask[];
  evidence?: Array<Record<string, any>>;
  findings?: Array<Record<string, any>>;
  decisions?: Array<Record<string, any>>;
  debug?: Record<string, any>;
  debugHistory?: Array<Record<string, any>>;
  transitions?: Array<{ from?: string; to?: string; at?: string; reason?: string; via?: string }>;
  counters?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface LifecyclePhaseStep {
  id: LifecyclePhase;
  label: string;
  state: "done" | "current" | "pending";
}

export interface LifecycleRunSummary {
  id: string;
  title: string;
  goal: string;
  status: LifecycleRunStatus;
  phase: LifecyclePhase;
  target: LifecycleTarget;
  autonomy: LifecycleAutonomy;
  sessionID?: string;
  statusReason?: string;
  createdAt?: string;
  updatedAt?: string;
  finishedAt?: string;
  pendingApproval?: { gate?: string; since?: string; formID?: string };
  progress: {
    tasksDone: number;
    tasksDoing: number;
    tasksTodo: number;
    tasksSkipped: number;
    tasksTotal: number;
    criteriaMet: number;
    criteriaTotal: number;
    evidenceCount: number;
    evidencePassed: number;
    evidenceFailed: number;
    findingsOpen: number;
    findingsTotal: number;
    decisions: number;
    transitions: number;
    debugRounds: number;
  };
  phases: LifecyclePhaseStep[];
  debug:
    | {
        round?: number;
        symptom?: string;
        rootCause?: string;
        reproduction?: string;
        fixPlan?: string;
      }
    | undefined;
}

export interface LifecycleRunDetail {
  run: LifecycleRunState;
  summary: LifecycleRunSummary;
  artifacts: Record<string, string>;
}

export interface LifecycleStartOptions {
  goal: string;
  target?: LifecycleTarget;
  autonomy?: LifecycleAutonomy;
  title?: string;
}

export interface LifecycleStartResult {
  runId: string;
  sessionID: string;
  run: LifecycleRunSummary;
  message: string;
  existing: boolean;
}

export interface LifecycleWaitOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  stopOn?: LifecycleRunStatus[];
}

export interface LifecycleWaitResult {
  detail: LifecycleRunDetail;
  timedOut: boolean;
}

export interface LifecycleSessionRequest {
  title: string;
  agent?: string;
}

export interface LifecycleStartRunRequest {
  sessionID: string;
  goal: string;
  target: LifecycleTarget;
  autonomy: LifecycleAutonomy;
  title?: string;
}

/**
 * Bridge used by the runtime, durable `ctx.lifecycle.*` primitives, HTTP API
 * and tool/CLI. `list`/`get` read lifecycle artifacts from disk; `start*`
 * require OpenCode RPC + session access.
 */
export interface LifecycleBridge {
  readonly directory: string;
  readonly artifactDir: string;
  readonly canStart: boolean;
  list(): LifecycleRunSummary[];
  get(runId: string): LifecycleRunDetail | undefined;
  createSession?(input: LifecycleSessionRequest): Promise<{ sessionID: string }>;
  startRun?(input: LifecycleStartRunRequest): Promise<LifecycleStartResult>;
  deleteSession?(sessionID: string): Promise<void>;
  /** One-shot start (background session + RPC start) used by API/tool/CLI. */
  startExternal?(input: LifecycleStartOptions): Promise<LifecycleStartResult>;
  /** Live chat transcript of a lifecycle-bound OpenCode session (when session access is available). */
  readSessionTranscript?(sessionID: string): Promise<AgentTranscript>;
}

/** Durable workflow-facing API exposed as `ctx.lifecycle`. */
export interface LifecycleContext {
  list(): Promise<LifecycleRunSummary[]>;
  get(runId: string): Promise<LifecycleRunDetail | undefined>;
  start(options: LifecycleStartOptions): Promise<LifecycleStartResult>;
  wait(runId: string, options?: LifecycleWaitOptions): Promise<LifecycleWaitResult>;
}

export function isLifecycleTarget(value: unknown): value is LifecycleTarget {
  return typeof value === "string" && (LIFECYCLE_TARGETS as readonly string[]).includes(value);
}

export function isLifecycleAutonomy(value: unknown): value is LifecycleAutonomy {
  return typeof value === "string" && (LIFECYCLE_AUTONOMIES as readonly string[]).includes(value);
}

export function isLifecycleRunStatus(value: unknown): value is LifecycleRunStatus {
  return typeof value === "string" && (LIFECYCLE_RUN_STATUSES as readonly string[]).includes(value);
}

export function isLifecycleRunId(value: unknown): value is string {
  return typeof value === "string" && LIFECYCLE_RUN_ID_PATTERN.test(value);
}

function lifecycleError(code: string, message: string, retryable = false): DurflowError {
  return new DurflowError(message, { code, retryable });
}

/** Validate/normalize a lifecycle start request. Defaults: target released, autonomy autopilot. */
export function normalizeLifecycleStartOptions(options: LifecycleStartOptions | undefined | null): Required<Pick<LifecycleStartOptions, "goal" | "target" | "autonomy">> & {
  title?: string;
} {
  if (!options || typeof options !== "object") {
    throw lifecycleError("lifecycle_invalid", "lifecycle.start requires an options object with a non-empty goal.");
  }
  const goal = typeof options.goal === "string" ? options.goal.trim() : "";
  if (!goal) throw lifecycleError("lifecycle_invalid", "lifecycle.start requires a non-empty goal.");
  if (goal.length > 8_000) throw lifecycleError("lifecycle_invalid", "lifecycle.start goal is too long (max 8000 characters).");
  const target = options.target === undefined ? "released" : options.target;
  if (!isLifecycleTarget(target)) {
    throw lifecycleError("lifecycle_invalid", `Invalid lifecycle target "${String(target)}". Use implemented, released or operated.`);
  }
  const autonomy = options.autonomy === undefined ? "autopilot" : options.autonomy;
  if (!isLifecycleAutonomy(autonomy)) {
    throw lifecycleError("lifecycle_invalid", `Invalid lifecycle autonomy "${String(autonomy)}". Use guided or autopilot.`);
  }
  const title = typeof options.title === "string" && options.title.trim() ? options.title.trim().slice(0, 200) : undefined;
  return { goal, target, autonomy, title };
}

export function normalizeLifecycleWaitOptions(options: LifecycleWaitOptions | undefined | null): {
  pollIntervalMs: number;
  timeoutMs: number;
  stopOn: LifecycleRunStatus[];
} {
  const source = options && typeof options === "object" ? options : {};
  const pollIntervalMs =
    typeof source.pollIntervalMs === "number" && Number.isFinite(source.pollIntervalMs)
      ? Math.max(10, Math.min(60_000, Math.trunc(source.pollIntervalMs)))
      : DEFAULT_LIFECYCLE_POLL_MS;
  const timeoutMs =
    typeof source.timeoutMs === "number" && Number.isFinite(source.timeoutMs)
      ? Math.max(0, Math.min(30 * 24 * 60 * 60 * 1000, Math.trunc(source.timeoutMs)))
      : DEFAULT_LIFECYCLE_WAIT_TIMEOUT_MS;
  const rawStopOn = Array.isArray(source.stopOn) && source.stopOn.length ? source.stopOn : [...DEFAULT_LIFECYCLE_WAIT_STOP_ON];
  const stopOn: LifecycleRunStatus[] = [];
  for (const status of rawStopOn) {
    if (!isLifecycleRunStatus(status)) {
      throw lifecycleError("lifecycle_invalid", `Invalid lifecycle wait stopOn status "${String(status)}". Valid: ${LIFECYCLE_RUN_STATUSES.join(", ")}.`);
    }
    if (!stopOn.includes(status)) stopOn.push(status);
  }
  return { pollIntervalMs, timeoutMs, stopOn };
}

/** Resolve the lifecycle artifacts directory for a project (honors .opencode/lifecycle.json artifactDir). */
export function resolveLifecycleArtifactDir(directory: string): string {
  let artifactDir: string = LIFECYCLE_DEFAULT_ARTIFACT_DIR;
  const configPath = join(directory, ".opencode", "lifecycle.json");
  if (existsSync(configPath)) {
    try {
      const raw = JSON.parse(readFileSync(configPath, "utf8"));
      if (raw && typeof raw === "object" && typeof raw.artifactDir === "string" && raw.artifactDir.trim()) {
        artifactDir = raw.artifactDir.trim();
      }
    } catch {
      // Ignore malformed lifecycle config; fall back to the documented default.
    }
  }
  return resolve(directory, artifactDir);
}

function requiredPhasesForTarget(target: LifecycleTarget): LifecyclePhase[] {
  switch (target) {
    case "implemented":
      return ["plan", "build", "verify", "review"];
    case "operated":
      return ["plan", "build", "verify", "review", "release", "operate"];
    default:
      return ["plan", "build", "verify", "review", "release"];
  }
}

function asArray<T = any>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

/** Normalize a raw state.json payload into a typed LifecycleRunState. */
export function normalizeLifecycleRun(raw: unknown): LifecycleRunState | undefined {
  const data = asRecord(raw);
  if (typeof data.id !== "string" || !LIFECYCLE_RUN_ID_PATTERN.test(data.id) || typeof data.goal !== "string") return undefined;
  const status = isLifecycleRunStatus(data.status) ? data.status : "active";
  const phase = typeof data.phase === "string" && (LIFECYCLE_PHASES as readonly string[]).includes(data.phase) ? (data.phase as LifecyclePhase) : "plan";
  return {
    ...data,
    id: data.id,
    goal: data.goal,
    status,
    phase,
    title: typeof data.title === "string" ? data.title : data.goal.slice(0, 80),
    target: isLifecycleTarget(data.target) ? data.target : "released",
    autonomy: isLifecycleAutonomy(data.autonomy) ? data.autonomy : "guided",
    pendingApproval: data.pendingApproval && typeof data.pendingApproval === "object" ? data.pendingApproval : undefined,
    criteria: asArray(data.criteria),
    tasks: asArray(data.tasks),
    evidence: asArray(data.evidence),
    findings: asArray(data.findings),
    decisions: asArray(data.decisions),
    debugHistory: asArray(data.debugHistory),
    transitions: asArray(data.transitions),
  } as LifecycleRunState;
}

/** Compute a compact, UI-friendly summary from a normalized lifecycle state. */
export function summarizeLifecycleRun(run: LifecycleRunState): LifecycleRunSummary {
  const target = isLifecycleTarget(run.target) ? run.target : "released";
  const status = isLifecycleRunStatus(run.status) ? run.status : "active";
  const phase = typeof run.phase === "string" && (LIFECYCLE_PHASES as readonly string[]).includes(run.phase) ? run.phase : "plan";
  const tasks = asArray<LifecycleTask>(run.tasks);
  const criteria = asArray<LifecycleCriterion>(run.criteria);
  const evidence = asArray<Record<string, any>>(run.evidence);
  const findings = asArray<Record<string, any>>(run.findings);
  const decisions = asArray<Record<string, any>>(run.decisions);
  const transitions = asArray<Record<string, any>>(run.transitions);

  const taskCount = (wanted: string) => tasks.filter((task) => task.status === wanted).length;
  const evidenceFailed = evidence.filter((item) => item.status === "fail").length;
  const findingsOpen = findings.filter((item) => item.status === "open").length;

  const sequence = requiredPhasesForTarget(target);
  const leftPhases = new Set(
    transitions
      .filter((item) => item && typeof item.from === "string" && typeof item.to === "string" && item.to !== "done")
      .map((item) => String(item.from)),
  );
  const phases: LifecyclePhaseStep[] = sequence.map((id, index) => {
    const label = id.charAt(0).toUpperCase() + id.slice(1);
    if (status === "done") return { id, label, state: "done" as const };
    if (phase === id) return { id, label, state: "current" as const };
    if (leftPhases.has(id)) return { id, label, state: "done" as const };
    const currentIndex = sequence.indexOf(phase);
    if (currentIndex >= 0 && index < currentIndex) return { id, label, state: "done" as const };
    return { id, label, state: "pending" as const };
  });

  const debugData = asRecord(run.debug);
  const debug =
    phase === "debug" || Object.keys(debugData).length > 0
      ? {
          round: typeof debugData.round === "number" ? debugData.round : undefined,
          symptom: typeof debugData.symptom === "string" ? debugData.symptom : undefined,
          rootCause: typeof debugData.rootCause === "string" ? debugData.rootCause : undefined,
          reproduction: typeof debugData.reproduction === "string" ? debugData.reproduction : undefined,
          fixPlan: typeof debugData.fixPlan === "string" ? debugData.fixPlan : undefined,
        }
      : undefined;

  return {
    id: run.id,
    title: typeof run.title === "string" && run.title ? run.title : run.goal.slice(0, 80),
    goal: run.goal,
    status,
    phase,
    target,
    autonomy: isLifecycleAutonomy(run.autonomy) ? run.autonomy : "guided",
    sessionID: typeof run.sessionID === "string" ? run.sessionID : undefined,
    statusReason: typeof run.statusReason === "string" ? run.statusReason : undefined,
    createdAt: typeof run.createdAt === "string" ? run.createdAt : undefined,
    updatedAt: typeof run.updatedAt === "string" ? run.updatedAt : undefined,
    finishedAt: typeof run.finishedAt === "string" ? run.finishedAt : undefined,
    pendingApproval: run.pendingApproval && typeof run.pendingApproval === "object" ? run.pendingApproval : undefined,
    progress: {
      tasksDone: taskCount("done"),
      tasksDoing: taskCount("doing"),
      tasksTodo: taskCount("todo"),
      tasksSkipped: taskCount("skipped"),
      tasksTotal: tasks.length,
      criteriaMet: criteria.filter((item) => item.status === "met").length,
      criteriaTotal: criteria.length,
      evidenceCount: evidence.length,
      evidencePassed: evidence.filter((item) => item.status === "pass").length,
      evidenceFailed,
      findingsOpen,
      findingsTotal: findings.length,
      decisions: decisions.length,
      transitions: transitions.length,
      debugRounds: asArray(run.debugHistory).length,
    },
    phases,
    debug,
  };
}

function readArtifact(runId: string, artifactDir: string, name: string): string | undefined {
  const path = join(artifactDir, "runs", runId, name);
  try {
    if (!existsSync(path)) return undefined;
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES) return undefined;
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Read all known Markdown artifacts for a run (bounded, read-only). */
export function readLifecycleArtifacts(directory: string, runId: string, artifactDir = resolveLifecycleArtifactDir(directory)): Record<string, string> {
  const artifacts: Record<string, string> = {};
  if (!isLifecycleRunId(runId)) return artifacts;
  for (const name of LIFECYCLE_ARTIFACT_NAMES) {
    const content = readArtifact(runId, artifactDir, name);
    if (content !== undefined) artifacts[name] = content;
  }
  return artifacts;
}

/** Read one lifecycle run directly from its state.json + artifacts. */
export function readLifecycleRun(directory: string, runId: string, artifactDir = resolveLifecycleArtifactDir(directory)): LifecycleRunDetail | undefined {
  if (!isLifecycleRunId(runId)) return undefined;
  const path = join(artifactDir, "runs", runId, "state.json");
  try {
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const run = normalizeLifecycleRun(raw);
    if (!run) return undefined;
    return { run, summary: summarizeLifecycleRun(run), artifacts: readLifecycleArtifacts(directory, runId, artifactDir) };
  } catch {
    return undefined;
  }
}

/** List lifecycle runs from on-disk state, newest updated first. */
export function listLifecycleRuns(directory: string, artifactDir = resolveLifecycleArtifactDir(directory)): LifecycleRunSummary[] {
  const runsRoot = join(artifactDir, "runs");
  if (!existsSync(runsRoot)) return [];
  let entries;
  try {
    entries = readdirSync(runsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const summaries: LifecycleRunSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isLifecycleRunId(entry.name)) continue;
    const detail = readLifecycleRun(directory, entry.name, artifactDir);
    if (detail) summaries.push(detail.summary);
  }
  summaries.sort((a, b) => {
    const left = a.updatedAt ?? a.createdAt ?? "";
    const right = b.updatedAt ?? b.createdAt ?? "";
    if (left !== right) return left < right ? 1 : -1;
    return a.id.localeCompare(b.id);
  });
  return summaries;
}

/** File-only bridge: dashboard/API reads work without any RPC or lifecycle plugin code. */
export function createFileLifecycleBridge(directory: string, artifactDir = resolveLifecycleArtifactDir(directory)): LifecycleBridge {
  const unavailable = (): never => {
    throw lifecycleError(
      "lifecycle_unavailable",
      "Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0) loaded with cross-plugin RPC. Listing and inspecting existing Lifecycle runs still works read-only.",
    );
  };
  return {
    directory,
    artifactDir,
    canStart: false,
    list: () => listLifecycleRuns(directory, artifactDir),
    get: (runId: string) => readLifecycleRun(directory, runId, artifactDir),
    startExternal: () => unavailable(),
  };
}

/**
 * Matching portable RPC contract for lifecycle >= 0.3.0. Kept inline so Durflow
 * has zero runtime dependencies; keep in sync with opencode-lifecycle's
 * src/rpc.ts (id, method names and input/output fields).
 */
export const lifecycleRpcDefinition = {
  id: LIFECYCLE_RPC_ID,
  methods: {
    list: {
      input: {
        type: "object",
        properties: { status: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { runs: { type: "array", items: { type: "object", additionalProperties: true } } },
        required: ["runs"],
        additionalProperties: false,
      },
    },
    get: {
      input: {
        type: "object",
        properties: { runId: { type: "string" } },
        required: ["runId"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          found: { type: "boolean" },
          run: { type: "object", additionalProperties: true },
        },
        required: ["found"],
        additionalProperties: false,
      },
    },
    status: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
    },
    start: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          goal: { type: "string" },
          target: { type: "string", enum: [...LIFECYCLE_TARGETS] },
          autonomy: { type: "string", enum: [...LIFECYCLE_AUTONOMIES] },
          title: { type: "string" },
        },
        required: ["sessionID", "goal"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          existing: { type: "boolean" },
          run: { type: "object", additionalProperties: true },
          message: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {},
} as const;

function extractSessionID(value: any): string | undefined {
  if (!value) return undefined;
  if (typeof value.id === "string" && value.id) return value.id;
  if (typeof value.sessionID === "string" && value.sessionID) return value.sessionID;
  if (typeof value.data?.id === "string" && value.data.id) return value.data.id;
  return undefined;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const value = error as Record<string, any>;
    const parts: string[] = [];
    for (const key of ["type", "code", "message", "name"]) {
      if (typeof value[key] === "string" && value[key]) parts.push(`${key}=${value[key]}`);
    }
    if (value.data !== undefined) {
      try {
        parts.push(`data=${JSON.stringify(value.data)}`);
      } catch {
        // ignore non-serializable details
      }
    }
    if (parts.length) return parts.join(" ");
    try {
      return JSON.stringify(value);
    } catch {
      // fall through
    }
  }
  return String(error);
}

function wrapRpcUnavailable(error: unknown): DurflowError {
  const detail = describeError(error);
  return lifecycleError(
    "lifecycle_unavailable",
    `Cannot call the opencode-lifecycle RPC (${detail}). Ensure opencode-lifecycle >= 0.3.0 is enabled in OpenCode and loaded alongside Durflow. Listing/inspecting existing Lifecycle runs still works read-only.`,
  );
}

/**
 * OpenCode-backed bridge: reads lifecycle files locally and, when the host
 * exposes cross-plugin RPC + session APIs, creates background sessions and
 * starts Lifecycle runs through the opencode-lifecycle RPC contract.
 */
export function createOpenCodeLifecycleBridge(
  ctx: PluginContext | any,
  options: { directory: string; artifactDir?: string; logger?: (level: "debug" | "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) => void },
): LifecycleBridge {
  const directory = options.directory;
  const artifactDir = options.artifactDir ?? resolveLifecycleArtifactDir(directory);
  const anyCtx = ctx as any;
  const rpc = anyCtx?.rpc;
  const sessionApi = anyCtx?.session;
  const canStart = typeof rpc === "function" && typeof sessionApi?.create === "function";
  const log = options.logger ?? (() => undefined);

  const createSession = async (input: LifecycleSessionRequest): Promise<{ sessionID: string }> => {
    if (!canStart || typeof sessionApi?.create !== "function") {
      throw lifecycleError(
        "lifecycle_unavailable",
        "Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0) loaded with session + RPC access in OpenCode.",
      );
    }
    const request: Record<string, unknown> = {
      title: input.title,
      location: { directory },
      metadata: { durflow: true, integration: "opencode-lifecycle" },
    };
    if (input.agent) request.agent = input.agent;
    const created = await sessionApi.create(request);
    const sessionID = extractSessionID(created);
    if (!sessionID) throw lifecycleError("lifecycle_error", "OpenCode session.create did not return a session id.");
    return { sessionID };
  };

  const startRun = async (input: LifecycleStartRunRequest): Promise<LifecycleStartResult> => {
    if (!canStart) {
      throw lifecycleError(
        "lifecycle_unavailable",
        "Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0) loaded with cross-plugin RPC.",
      );
    }
    let response: any;
    try {
      const client = rpc(lifecycleRpcDefinition);
      if (!client || typeof client.start !== "function") throw new Error("RPC client has no start method");
      response = await client.start({
        sessionID: input.sessionID,
        goal: input.goal,
        target: input.target,
        autonomy: input.autonomy,
        ...(input.title ? { title: input.title } : {}),
      });
    } catch (error) {
      log("warn", "Lifecycle RPC start failed", { error: describeError(error) });
      throw wrapRpcUnavailable(error);
    }
    if (!response || typeof response !== "object") {
      throw lifecycleError("lifecycle_error", "The opencode-lifecycle RPC returned an invalid response.");
    }
    if (response.ok !== true) {
      const message = typeof response.error === "string" && response.error ? response.error : "The opencode-lifecycle plugin rejected the start request.";
      const conflict = /already has lifecycle run/i.test(message);
      throw lifecycleError(conflict ? "lifecycle_conflict" : "lifecycle_error", message);
    }
    const normalized = normalizeLifecycleRun(response.run);
    if (!normalized) throw lifecycleError("lifecycle_error", "The opencode-lifecycle RPC returned an invalid run state.");
    const summary = summarizeLifecycleRun(normalized);
    return {
      runId: normalized.id,
      sessionID: input.sessionID,
      run: summary,
      message: typeof response.message === "string" ? response.message : "",
      existing: response.existing === true,
    };
  };

  const deleteSession = async (sessionID: string): Promise<void> => {
    if (typeof sessionApi?.remove === "function") await sessionApi.remove({ sessionID });
  };

  const readSessionTranscript = async (sessionID: string): Promise<AgentTranscript> => {
    if (!sessionApi || typeof sessionApi.context !== "function") {
      throw lifecycleError(
        "transcript_unavailable",
        "Live session transcripts require OpenCode session.context access, which is not available in this host.",
      );
    }
    try {
      const raw = await sessionApi.context({ sessionID });
      return normalizeTranscript(raw, sessionID);
    } catch (error) {
      throw lifecycleError(
        "transcript_unavailable",
        `Could not read transcript for OpenCode session ${sessionID}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const startExternal = async (raw: LifecycleStartOptions): Promise<LifecycleStartResult> => {
    const opts = normalizeLifecycleStartOptions(raw);
    if (!canStart) {
      throw lifecycleError(
        "lifecycle_unavailable",
        "Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0) loaded with cross-plugin RPC. Listing and inspecting existing Lifecycle runs works read-only.",
      );
    }
    const titleForSession = opts.title ? `Lifecycle: ${opts.title}` : `Lifecycle: ${opts.goal.replace(/\s+/g, " ").slice(0, 60)}`;
    const created = await createSession({ title: titleForSession, agent: opts.autonomy === "guided" ? undefined : "lifecycle-autopilot" });
    try {
      return await startRun({ sessionID: created.sessionID, goal: opts.goal, target: opts.target, autonomy: opts.autonomy, title: opts.title });
    } catch (error) {
      await deleteSession(created.sessionID).catch(() => undefined);
      throw error;
    }
  };

  return {
    directory,
    artifactDir,
    canStart,
    list: () => listLifecycleRuns(directory, artifactDir),
    get: (runId: string) => readLifecycleRun(directory, runId, artifactDir),
    createSession,
    startRun,
    deleteSession,
    startExternal,
    readSessionTranscript,
  };
}

/** Render a compact lifecycle run summary for the tool/command output. */
export function formatLifecycleRunSummary(summary: LifecycleRunSummary): string {
  const p = summary.progress;
  const lines = [
    `${summary.id} · ${summary.title} · ${summary.status} · phase ${summary.phase}`,
    `Goal: ${summary.goal}`,
    `Target: ${summary.target} · autonomy ${summary.autonomy}${summary.sessionID ? ` · session ${summary.sessionID}` : ""}`,
    `Progress: tasks ${p.tasksDone}/${p.tasksTotal}${p.tasksDoing ? ` (+${p.tasksDoing} doing)` : ""} · criteria ${p.criteriaMet}/${p.criteriaTotal} · evidence ${p.evidenceCount} (${p.evidencePassed} pass, ${p.evidenceFailed} fail) · findings open ${p.findingsOpen}/${p.findingsTotal} · decisions ${p.decisions}`,
  ];
  if (summary.phases.length) lines.push(`Phases: ${summary.phases.map((step) => `${step.label}${step.state === "current" ? " (current)" : step.state === "done" ? " ✓" : ""}`).join(" → ")}${summary.debug ? " ⟳ Debug" : ""}`);
  if (summary.statusReason) lines.push(`Reason: ${summary.statusReason}`);
  if (summary.pendingApproval?.gate) lines.push(`Pending approval: ${summary.pendingApproval.gate}`);
  if (summary.updatedAt) lines.push(`Updated: ${summary.updatedAt}`);
  return lines.join("\n");
}
