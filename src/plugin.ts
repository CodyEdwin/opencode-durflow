import type { Context as PluginContext, Plugin as OpenCodePlugin } from "@opencode/plugin/promise/plugin";
import { loadConfig, type DurflowConfig } from "./config.js";
import { DurflowError } from "./core/errors.js";
import { DurflowRuntime, type RunDetail } from "./core/runtime.js";
import type { RunStatus } from "./core/types.js";
import { createOpenCodeHost } from "./host/opencode.js";
import {
  createOpenCodeLifecycleBridge,
  formatLifecycleRunSummary,
  type LifecycleBridge,
} from "./integrations/lifecycle.js";
import { formatTranscriptText } from "./host/transcript.js";
import { startApiServer, type ApiServerHandle, type WorkflowStatusInfo } from "./server.js";
import { loadWorkflowSet } from "./workflows/loader.js";
import { defineWorkflow, isWorkflowDefinition } from "./workflows/types.js";
import { PLUGIN_ID, PLUGIN_VERSION, TOOL_NAME } from "./version.js";

export { PLUGIN_ID, PLUGIN_VERSION, TOOL_NAME };

export interface DurflowPluginState {
  directory: string;
  config: DurflowConfig;
  runtime?: DurflowRuntime;
  api?: ApiServerHandle;
  apiError?: string;
  lifecycle?: LifecycleBridge;
  workflowStatus: WorkflowStatusInfo;
}

type LogFn = (level: "debug" | "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) => void;

function resolveDirectory(ctx: PluginContext): string {
  const location: any = (ctx as any).location ?? {};
  if (typeof location.directory === "string" && location.directory) return location.directory;
  if (typeof location.project?.directory === "string" && location.project.directory) return location.project.directory;
  return process.cwd();
}

function makeLogger(): LogFn {
  const debug = process.env.OPENCODE_DURFLOW_DEBUG === "1" || process.env.OPENCODE_DURFLOW_DEBUG === "true";
  return (level, message, meta) => {
    if (level === "debug" || level === "info") {
      if (!debug) return;
    }
    const suffix = meta && Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : "";
    console.error(`[opencode-durflow] ${level}: ${message}${suffix}`);
  };
}

export const durflowToolDescription = (): string =>
  [
    "Durflow — durable workflow execution built into OpenCode (Temporal-style, backed by a local SQLite journal).",
    "Use Durflow for long-running, multi-step or human-in-the-loop agent work that should survive crashes and be observable.",
    "",
    "Actions:",
    "- status: show runtime, worker, dashboard URL and run counts (start here).",
    "- ui: URL of the Durflow web dashboard.",
    "- workflows: list registered workflows and any workflow-file load errors.",
    "- reload: re-import workflow files from .opencode/durflow/workflows.",
    "- start: start a run. Fields: workflow (name), input (JSON value), id (optional custom run id).",
    "- list: list runs; optional status, workflow, limit.",
    "- get: inspect one run (runId): run state, operations, signals, recent events.",
    "- signal: deliver a durable signal to a run (runId, name, payload) — e.g. approval decisions.",
    "- cancel: cancel a run (runId, optional reason).",
    "- lifecycle: list opencode-lifecycle runs, inspect one with lifecycleRunId, or start an Autopilot run with goal/target/autonomy/title (requires opencode-lifecycle >= 0.3.0).",
    "- transcript: read the live/recent agent chat log (reasoning, streamed text, tool calls, outputs). Set runId for a Durflow run (optional sessionID picks an agent session; limit messages with limit) or lifecycleRunId for a Lifecycle run.",
    "- help: action reference.",
    "",
    "Workflows can call OpenCode models/agents (including OpenCode Go) through ctx.generate and ctx.agent, and durable Lifecycle runs through ctx.lifecycle.start/wait. Runs execute in the background and can be watched live in the web UI.",
  ].join("\n");

export const durflowToolInput = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["status", "ui", "workflows", "reload", "start", "list", "get", "signal", "cancel", "lifecycle", "transcript", "help"],
      description: "Durflow action to perform.",
    },
    workflow: { type: "string", description: "Workflow name for action=start, or filter for action=list." },
    input: { description: "JSON input value for action=start (any JSON value)." },
    id: { type: "string", description: "Optional custom run id for action=start." },
    runId: { type: "string", description: "Run id for action=get/signal/cancel." },
    name: { type: "string", description: "Signal name for action=signal (e.g. approval)." },
    payload: { description: "Signal payload for action=signal (any JSON value)." },
    reason: { type: "string", description: "Cancellation reason for action=cancel." },
    status: {
      type: "string",
      description: "Optional status filter for action=list: pending, running, waiting, completed, failed, cancelled (comma separated).",
    },
    limit: { type: "number", description: "Maximum runs for action=list (default 20), or maximum transcript messages for action=transcript (default 50, 0 = all)." },
    sessionID: { type: "string", description: "OpenCode session id for action=transcript when a run has multiple agent/lifecycle sessions." },
    lifecycleRunId: { type: "string", description: "Lifecycle run id for action=lifecycle inspection." },
    goal: { type: "string", description: "Goal for action=lifecycle to start a Lifecycle run." },
    target: {
      type: "string",
      enum: ["implemented", "released", "operated"],
      description: "Definition of done for a Lifecycle run started via action=lifecycle (default released).",
    },
    autonomy: {
      type: "string",
      enum: ["guided", "autopilot"],
      description: "Autonomy for a Lifecycle run started via action=lifecycle (default autopilot).",
    },
    title: { type: "string", description: "Optional title for a Lifecycle run started via action=lifecycle." },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

interface ToolRuntime {
  directory: string;
  config: DurflowConfig;
  runtime?: DurflowRuntime;
  api?: ApiServerHandle;
  apiError?: string;
  lifecycle?: LifecycleBridge;
  workflowStatus: WorkflowStatusInfo;
  reloadWorkflows: () => Promise<WorkflowStatusInfo>;
}

function formatRunLine(run: any): string {
  const waiting = run.waitingFor?.kind === "signal" ? ` (signal: ${run.waitingFor.name})` : run.waitingFor?.kind === "timer" ? " (timer)" : "";
  return `${run.id} · ${run.workflow} · ${run.status}${waiting} · created ${new Date(run.createdAt).toISOString()}`;
}

function formatStatus(state: ToolRuntime): string {
  const runtime = state.runtime;
  if (!runtime) return "Durflow runtime is not running.";
  const stats = runtime.getStats();
  const lines = [
    `Durflow ${PLUGIN_VERSION} — ${stats.worker.started ? "worker running" : "worker stopped"}`,
    `Dashboard: ${state.api?.url ?? (state.apiError ? `unavailable (${state.apiError})` : "disabled")}`,
    `Project: ${state.directory}`,
    `Database: ${state.config.dbPath}`,
    `Workflows: ${stats.workflows} registered (${state.workflowStatus.builtinCount} built-in, ${state.workflowStatus.userCount} user)${state.workflowStatus.errors.length ? `, ${state.workflowStatus.errors.length} load error(s)` : ""}`,
    `Worker: ${stats.worker.instanceId} · concurrency ${stats.worker.maxConcurrentRuns} · lease ${stats.worker.leaseMs}ms · poll ${stats.worker.pollIntervalMs}ms · active ${stats.active}`,
    `Runs: ${stats.counts.total} total · running ${stats.counts.running} · waiting ${stats.counts.waiting} · pending ${stats.counts.pending} · completed ${stats.counts.completed} · failed ${stats.counts.failed} · cancelled ${stats.counts.cancelled}`,
  ];
  if (state.lifecycle) {
    const lifecycleRuns = state.lifecycle.list();
    lines.push(
      `Lifecycle: ${lifecycleRuns.length} run(s) · ${state.lifecycle.canStart ? "start via RPC available" : "read-only (needs opencode-lifecycle >= 0.3.0 to start)"}`,
    );
  }
  if (state.workflowStatus.errors.length) {
    lines.push("", "Workflow load errors:");
    for (const item of state.workflowStatus.errors) lines.push(`- ${item.file}: ${item.error}`);
  }
  return lines.join("\n");
}

function formatWorkflows(state: ToolRuntime): string {
  const runtime = state.runtime;
  if (!runtime) return "Durflow runtime is not running.";
  const workflows = runtime.listWorkflows();
  const lines: string[] = [];
  if (workflows.length === 0) lines.push("No workflows registered.");
  for (const wf of workflows) {
    lines.push(`- ${wf.name}${wf.builtIn ? " [built-in]" : ""}: ${wf.description ?? "No description."}`);
  }
  if (state.workflowStatus.errors.length) {
    lines.push("", "Load errors:");
    for (const item of state.workflowStatus.errors) lines.push(`- ${item.file}: ${item.error}`);
  }
  return lines.join("\n");
}

function summarizeDetail(detail: RunDetail, dashboardUrl?: string): string {
  const { run, operations, signals, events } = detail;
  const lines = [
    `Run ${run.id} · ${run.workflow} · ${run.status}${run.waitingFor ? ` (waiting for ${run.waitingFor.kind === "signal" ? `signal ${run.waitingFor.name}` : "timer"})` : ""}`,
    `Created: ${new Date(run.createdAt).toISOString()}${run.finishedAt ? ` · finished: ${new Date(run.finishedAt).toISOString()}` : ""}`,
  ];
  if (dashboardUrl) lines.push(`Dashboard: ${dashboardUrl}/#/runs/${encodeURIComponent(run.id)}`);
  if (run.error) lines.push(`Error: ${run.error.name}: ${run.error.message}`);
  if (run.output !== undefined) {
    const out = JSON.stringify(run.output);
    lines.push(`Output: ${out.length > 1200 ? `${out.slice(0, 1200)}…` : out}`);
  }
  lines.push("", `Operations (${operations.length}):`);
  for (const op of operations.slice(-20)) {
    lines.push(`  #${op.seq} ${op.kind} "${op.name}" ${op.status} attempts=${op.attempts}${op.result !== undefined ? ` result=${JSON.stringify(op.result).slice(0, 140)}` : ""}${op.error ? ` error=${op.error.message}` : ""}`);
  }
  if (signals.length) {
    lines.push("", `Signals (${signals.length}):`);
    for (const signal of signals) lines.push(`  #${signal.id} ${signal.name} ${signal.consumedSeq !== undefined ? "consumed" : "queued"}`);
  }
  lines.push("", `Recent events (${Math.min(events.length, 12)} of ${events.length}):`);
  for (const event of events.slice(-12)) lines.push(`  ${new Date(event.createdAt).toISOString()} ${event.type}`);
  return lines.join("\n");
}

function parseActionListStatus(value: unknown): RunStatus[] | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parts = value.split(",").map((item) => item.trim()).filter(Boolean);
  const valid: RunStatus[] = ["pending", "running", "waiting", "completed", "failed", "cancelled"];
  for (const part of parts) {
    if (!valid.includes(part as RunStatus)) {
      throw new DurflowError(`Unknown status "${part}". Valid: ${valid.join(", ")}.`, { code: "invalid_request" });
    }
  }
  return parts as RunStatus[];
}

export async function runDurflowAction(state: ToolRuntime, args: Record<string, any>): Promise<string> {
  const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
  const runtime = state.runtime;
  if (action === "help") return durflowToolDescription();
  if (!runtime) return "Error: Durflow runtime is not running.";
  switch (action) {
    case "status":
      return formatStatus(state);
    case "ui":
      return state.api?.url ?? (state.apiError ? `Dashboard unavailable: ${state.apiError}` : "Dashboard is disabled (set ui=true in .opencode/durflow.json).");
    case "workflows":
      return formatWorkflows(state);
    case "reload": {
      const status = await state.reloadWorkflows();
      return `Reloaded workflows: ${runtime.listWorkflows().length} registered (${status.userCount} user, ${status.builtinCount} built-in)${status.errors.length ? `, ${status.errors.length} load error(s)` : ""}.${status.errors.length ? `\nErrors:\n${status.errors.map((item) => `- ${item.file}: ${item.error}`).join("\n")}` : ""}`;
    }
    case "start": {
      if (typeof args.workflow !== "string" || !args.workflow.trim()) {
        throw new DurflowError("action=start requires `workflow` (name of a registered workflow).", { code: "invalid_request" });
      }
      const run = runtime.createRun({
        workflow: args.workflow.trim(),
        input: args.input,
        id: typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined,
      });
      const url = state.api ? `${state.api.url}/#/runs/${encodeURIComponent(run.id)}` : undefined;
      return `Started run ${run.id} (${run.workflow}, target status pending).${url ? `\nDashboard: ${url}` : ""}`;
    }
    case "list": {
      const statuses = parseActionListStatus(args.status);
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(100, Math.trunc(args.limit))) : 20;
      const result = runtime.listRuns({
        status: statuses,
        workflow: typeof args.workflow === "string" && args.workflow.trim() ? args.workflow.trim() : undefined,
        limit,
      });
      if (result.runs.length === 0) return "No runs match.";
      return [`Runs (${result.runs.length} of ${result.total}):`, ...result.runs.map((run) => `- ${formatRunLine(run)}`)].join("\n");
    }
    case "get": {
      if (typeof args.runId !== "string" || !args.runId.trim()) {
        throw new DurflowError("action=get requires `runId`.", { code: "invalid_request" });
      }
      const detail = runtime.getRunDetail(args.runId.trim());
      return summarizeDetail(detail, state.api?.url);
    }
    case "signal": {
      if (typeof args.runId !== "string" || !args.runId.trim()) {
        throw new DurflowError("action=signal requires `runId`.", { code: "invalid_request" });
      }
      if (typeof args.name !== "string" || !args.name.trim()) {
        throw new DurflowError("action=signal requires `name`.", { code: "invalid_request" });
      }
      const result = runtime.sendSignal(args.runId.trim(), args.name.trim(), args.payload);
      return `Delivered signal "${result.signal.name}" (#${result.signal.id}) to run ${result.run.id}. Run status: ${result.run.status}.`;
    }
    case "cancel": {
      if (typeof args.runId !== "string" || !args.runId.trim()) {
        throw new DurflowError("action=cancel requires `runId`.", { code: "invalid_request" });
      }
      const result = runtime.cancel(args.runId.trim(), typeof args.reason === "string" ? args.reason : undefined);
      return result.immediate
        ? `Run ${result.run.id} cancelled.`
        : `Cancellation requested for run ${result.run.id}; it stops at the next durable boundary.`;
    }
    case "lifecycle": {
      const bridge = state.lifecycle;
      if (!bridge) return "Error: Lifecycle integration is not available in this runtime.";
      const lifecycleRunId = typeof args.lifecycleRunId === "string" ? args.lifecycleRunId.trim() : "";
      if (typeof args.goal === "string" && args.goal.trim()) {
        if (!bridge.canStart || typeof bridge.startExternal !== "function") {
          throw new DurflowError(
            "Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0) loaded with cross-plugin RPC. Listing and inspecting existing Lifecycle runs still works read-only.",
            { code: "lifecycle_unavailable" },
          );
        }
        const started = await bridge.startExternal({
          goal: args.goal,
          target: args.target,
          autonomy: args.autonomy,
          title: typeof args.title === "string" ? args.title : undefined,
        });
        const url = state.api ? `${state.api.url}/#/lifecycle/${encodeURIComponent(started.runId)}` : undefined;
        return `Started lifecycle run ${started.runId} (${started.run.autonomy}, target ${started.run.target})${started.existing ? " [already existed]" : ""}.\nSession: ${started.sessionID}${started.message ? `\n${started.message}` : ""}${url ? `\nDashboard: ${url}` : ""}`;
      }
      if (lifecycleRunId) {
        const detail = bridge.get(lifecycleRunId);
        if (!detail) throw new DurflowError(`Lifecycle run "${lifecycleRunId}" was not found.`, { code: "lifecycle_not_found" });
        const lines = [formatLifecycleRunSummary(detail.summary)];
        const artifacts = Object.keys(detail.artifacts);
        if (artifacts.length) lines.push(`Artifacts: ${artifacts.join(", ")}`);
        if (state.api) lines.push(`Dashboard: ${state.api.url}/#/lifecycle/${encodeURIComponent(lifecycleRunId)}`);
        lines.push(`Artifact directory: ${bridge.artifactDir}`);
        return lines.join("\n");
      }
      const runs = bridge.list();
      if (!runs.length) {
        return `No lifecycle runs found. Lifecycle integration: ${bridge.canStart ? "ready (RPC start available)" : "read-only (opencode-lifecycle >= 0.3.0 needed to start runs)"}.\nArtifacts: ${bridge.artifactDir}`;
      }
      return [
        `Lifecycle runs (${runs.length}) · integration ${bridge.canStart ? "RPC start available" : "read-only"}:`,
        ...runs.slice(0, 20).map((run) => `- ${run.id} · ${run.title} · ${run.status} · phase ${run.phase} · tasks ${run.progress.tasksDone}/${run.progress.tasksTotal} · criteria ${run.progress.criteriaMet}/${run.progress.criteriaTotal}`),
      ].join("\n");
    }
    case "transcript": {
      const limitArg = args.limit;
      const limit =
        typeof limitArg === "number" && Number.isFinite(limitArg)
          ? limitArg === 0
            ? 0
            : Math.max(1, Math.min(200, Math.trunc(limitArg)))
          : 50;
      const lifecycleRunId = typeof args.lifecycleRunId === "string" ? args.lifecycleRunId.trim() : "";
      if (lifecycleRunId) {
        const bridge = state.lifecycle;
        if (!bridge) return "Error: Lifecycle integration is not available in this runtime.";
        const detail = bridge.get(lifecycleRunId);
        if (!detail) throw new DurflowError(`Lifecycle run "${lifecycleRunId}" was not found.`, { code: "lifecycle_not_found" });
        const sessionID =
          (typeof detail.run.sessionID === "string" && detail.run.sessionID) ||
          (typeof detail.summary.sessionID === "string" && detail.summary.sessionID) ||
          "";
        if (!sessionID) {
          throw new DurflowError(`Lifecycle run "${lifecycleRunId}" has no OpenCode session bound yet.`, { code: "session_not_found" });
        }
        if (typeof bridge.readSessionTranscript !== "function") {
          throw new DurflowError(
            "Live Lifecycle transcripts require OpenCode session access. Start OpenCode with the opencode-lifecycle plugin (>=0.3.0) instead of a read-only file reader.",
            { code: "transcript_unavailable" },
          );
        }
        const transcript = await bridge.readSessionTranscript(sessionID);
        const header = [
          `Lifecycle run ${lifecycleRunId} · session ${sessionID} · ${detail.summary.status} · phase ${detail.summary.phase}`,
          `Agent chat: ${transcript.status} · ${transcript.messages.length} of ${transcript.totalMessages} message(s)${transcript.truncated ? " · earlier content hidden" : ""}`,
        ];
        if (state.api) header.push(`Dashboard: ${state.api.url}/#/lifecycle/${encodeURIComponent(lifecycleRunId)}`);
        const body = formatTranscriptText(transcript, { limit, maxChars: 12_000 });
        return [...header, "", body || "(no messages yet)"].join("\n");
      }
      if (typeof args.runId !== "string" || !args.runId.trim()) {
        throw new DurflowError("action=transcript requires `runId` (Durflow run) or `lifecycleRunId` (Lifecycle run).", { code: "invalid_request" });
      }
      const runId = args.runId.trim();
      const result = await runtime.getRunTranscripts(runId);
      const entries = result.transcripts;
      if (entries.length === 0) {
        return `No agent transcript recorded for run ${runId} yet.${state.api ? `\nDashboard: ${state.api.url}/#/runs/${encodeURIComponent(runId)}` : ""}`;
      }
      const requestedSession = typeof args.sessionID === "string" ? args.sessionID.trim() : "";
      let entry = entries[0];
      if (requestedSession) {
        const found = entries.find((item) => item.sessionID === requestedSession);
        if (!found) {
          throw new DurflowError(
            `No transcript for session "${requestedSession}" in run ${runId}. Available: ${entries.map((item) => item.sessionID).join(", ")}.`,
            { code: "session_not_found" },
          );
        }
        entry = found;
      } else {
        const active = entries.find((item) => item.active);
        if (active) entry = active;
      }
      const transcript = entry.transcript;
      const header = [
        `Run ${runId} · ${entry.kind} ${entry.name} · session ${entry.sessionID} · ${entry.active ? "LIVE" : entry.operationStatus}${entry.lifecycleRunId ? ` · lifecycle ${entry.lifecycleRunId}` : ""}`,
        `Agent chat: ${transcript.status} · ${transcript.messages.length} of ${transcript.totalMessages} message(s)${transcript.truncated ? " · earlier content hidden" : ""}`,
      ];
      if (entries.length > 1) header.push(`Sessions: ${entries.map((item) => `${item.sessionID} (${item.kind}${item.active ? ", live" : ""})`).join(", ")}`);
      if (state.api) header.push(`Dashboard: ${state.api.url}/#/runs/${encodeURIComponent(runId)}`);
      const body = formatTranscriptText(transcript, { limit, maxChars: 12_000 });
      return [...header, "", body || "(no messages yet)"].join("\n");
    }
    default:
      return `Error: unknown action "${action}". Valid actions: status, ui, workflows, reload, start, list, get, signal, cancel, lifecycle, transcript, help.`;
  }
}

function createDurflowTool(state: ToolRuntime) {
  return {
    name: TOOL_NAME,
    description: durflowToolDescription(),
    input: durflowToolInput,
    execute: async (args: unknown, _context: any) => {
      try {
        const content = await runDurflowAction(state, (args ?? {}) as Record<string, any>);
        return { content };
      } catch (error) {
        if (error instanceof DurflowError) {
          return { content: `Error: ${error.message}` };
        }
        return { content: `Error: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

export const DURFLOW_COMMAND_HELP = [
  "/durflow — Durflow durable workflows in this session",
  "  /durflow status                 runtime, worker, dashboard URL and run counts",
  "  /durflow ui                     dashboard URL",
  "  /durflow workflows              list registered workflows",
  "  /durflow reload                 reload .opencode/durflow/workflows",
  "  /durflow start <workflow> [json] start a run (input defaults to workflow example)",
  "  /durflow list [status]          list recent runs",
  "  /durflow get <runId>            inspect a run",
  "  /durflow signal <runId> <name> [json]  deliver a signal/approval",
  "  /durflow cancel <runId> [reason] cancel a run",
  "  /durflow lifecycle              list opencode-lifecycle runs (or: lifecycle start <goal> / lifecycle <runId>)",
  "  /durflow transcript <runId> [sessionID]      watch/replay an agent chat log for a Durflow run",
  "  /durflow lifecycle-transcript <runId>        watch/replay the agent chat log of a Lifecycle run",
].join("\n");

function splitFirst(text: string): [string, string] {
  const trimmed = text.trim();
  if (!trimmed) return ["", ""];
  const index = trimmed.search(/\s/);
  if (index === -1) return [trimmed, ""];
  return [trimmed.slice(0, index), trimmed.slice(index + 1).trim()];
}

function parseJsonArg(text: string, label: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    throw new DurflowError(`${label} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      code: "invalid_request",
    });
  }
}

export function createDurflowCommandHandler(state: ToolRuntime, notify: (sessionID: string, text: string) => Promise<void>) {
  return async function handleCommand(sessionID: string, rawText: string): Promise<void> {
    const trimmed = (rawText ?? "").trim();
    const [subRaw, rest] = splitFirst(trimmed);
    const sub = (subRaw || "status").toLowerCase();
    try {
      let message: string;
      if (sub === "help" || sub === "?") {
        message = DURFLOW_COMMAND_HELP;
      } else if (sub === "status" || sub === "ui" || sub === "workflows" || sub === "reload") {
        message = await runDurflowAction(state, { action: sub });
      } else if (sub === "start") {
        const [workflow, jsonText] = splitFirst(rest);
        if (!workflow) {
          message = "Usage: /durflow start <workflow> [json-input]";
        } else {
          const input = parseJsonArg(jsonText, "Workflow input");
          message = await runDurflowAction(state, { action: "start", workflow, input });
        }
      } else if (sub === "list") {
        message = await runDurflowAction(state, { action: "list", status: rest || undefined });
      } else if (sub === "get" || sub === "show") {
        const [runId] = splitFirst(rest);
        if (!runId) message = "Usage: /durflow get <runId>";
        else message = await runDurflowAction(state, { action: "get", runId });
      } else if (sub === "signal") {
        const [runId, nameAndPayload] = splitFirst(rest);
        const [name, payloadText] = splitFirst(nameAndPayload);
        if (!runId || !name) {
          message = "Usage: /durflow signal <runId> <name> [json-payload]";
        } else {
          const payload = parseJsonArg(payloadText, "Signal payload");
          message = await runDurflowAction(state, { action: "signal", runId, name, payload });
        }
      } else if (sub === "cancel") {
        const [runId, reason] = splitFirst(rest);
        if (!runId) message = "Usage: /durflow cancel <runId> [reason]";
        else message = await runDurflowAction(state, { action: "cancel", runId, reason: reason || undefined });
      } else if (sub === "lifecycle") {
        if (!rest) {
          message = await runDurflowAction(state, { action: "lifecycle" });
        } else if (rest === "start" || rest.startsWith("start ")) {
          const goal = rest.slice("start".length).trim();
          if (!goal) message = "Usage: /durflow lifecycle start <goal>";
          else message = await runDurflowAction(state, { action: "lifecycle", goal });
        } else {
          message = await runDurflowAction(state, { action: "lifecycle", lifecycleRunId: rest });
        }
      } else if (sub === "transcript") {
        const [runId, sessionID] = splitFirst(rest);
        if (!runId) message = "Usage: /durflow transcript <runId> [sessionID]";
        else message = await runDurflowAction(state, { action: "transcript", runId, sessionID: sessionID || undefined });
      } else if (sub === "lifecycle-transcript") {
        const [lifecycleRunId] = splitFirst(rest);
        if (!lifecycleRunId) message = "Usage: /durflow lifecycle-transcript <lifecycleRunId>";
        else message = await runDurflowAction(state, { action: "transcript", lifecycleRunId });
      } else {
        message = `Unknown /durflow subcommand "${sub}".\n\n${DURFLOW_COMMAND_HELP}`;
      }
      await notify(sessionID, message);
    } catch (error) {
      const message = error instanceof DurflowError ? error.message : error instanceof Error ? error.message : String(error);
      await notify(sessionID, `Error: ${message}`);
    }
  };
}

interface Disposable {
  dispose?: () => Promise<void> | void;
}

async function registerDisposable(
  cleanups: Array<() => Promise<void> | void>,
  label: string,
  fn: () => Promise<Disposable | void>,
  log: LogFn,
): Promise<void> {
  try {
    const registration = await fn();
    if (registration && typeof registration.dispose === "function") {
      cleanups.push(async () => {
        try {
          await registration.dispose!();
        } catch (error) {
          log("warn", `Failed to dispose ${label}`, { error: String(error) });
        }
      });
    }
  } catch (error) {
    log("error", `Could not register ${label}`, { error: String(error) });
  }
}

export const opencodeDurflowPlugin: OpenCodePlugin = {
  id: PLUGIN_ID,
  async setup(ctx: PluginContext) {
    const log = makeLogger();
    const cleanups: Array<() => Promise<void> | void> = [];
    const directory = resolveDirectory(ctx);
    let runtime: DurflowRuntime | undefined;
    let api: ApiServerHandle | undefined;
    let apiError: string | undefined;
    let lifecycle: LifecycleBridge | undefined;

    let workflowStatus: WorkflowStatusInfo = { errors: [], files: [], userCount: 0, builtinCount: 0 };
    let config: DurflowConfig;
    try {
      config = loadConfig(directory, (ctx as any).options);
    } catch (error) {
      log("error", "Could not load Durflow configuration", { error: String(error) });
      return () => {};
    }

    try {
      const host = createOpenCodeHost(ctx, { directory, logger: log });
      lifecycle = createOpenCodeLifecycleBridge(ctx, { directory, logger: log });
      runtime = new DurflowRuntime({
        storePath: config.dbPath,
        host,
        pollIntervalMs: config.pollIntervalMs,
        leaseMs: config.leaseMs,
        maxConcurrentRuns: config.maxConcurrentRuns,
        lifecycle,
        onLog: log,
      });

      const loadAndRegister = async (): Promise<WorkflowStatusInfo> => {
        const result = await loadWorkflowSet({
          workflowsDir: config.workflowsDir,
          includeBuiltins: config.builtinWorkflows,
        });
        runtime!.replaceWorkflows(result.definitions);
        workflowStatus = {
          errors: result.errors,
          files: result.files,
          userCount: result.userCount,
          builtinCount: result.builtinCount,
        };
        for (const item of result.errors) {
          log("warn", "Workflow file failed to load", { file: item.file, error: item.error });
        }
        return workflowStatus;
      };
      await loadAndRegister();

      runtime.start();
      log("info", "Durflow runtime started", {
        directory,
        dbPath: config.dbPath,
        workflowsDir: config.workflowsDir,
        workflows: runtime.listWorkflows().length,
      });

      if (config.ui) {
        try {
          api = await startApiServer({
            runtime,
            host: config.host,
            port: config.port,
            projectDirectory: directory,
            version: PLUGIN_VERSION,
            getWorkflowStatus: () => workflowStatus,
            reloadWorkflows: () => loadAndRegister(),
            lifecycle,
            logger: log,
          });
          log("info", "Durflow dashboard listening", { url: api.url });
        } catch (error) {
          apiError = error instanceof Error ? error.message : String(error);
          log("error", "Could not start Durflow dashboard/API", { error: apiError });
        }
      }

      const toolRuntime: ToolRuntime = {
        directory,
        config,
        runtime,
        get lifecycle() {
          return lifecycle;
        },
        get api() {
          return api;
        },
        get apiError() {
          return apiError;
        },
        get workflowStatus() {
          return workflowStatus;
        },
        reloadWorkflows: () => loadAndRegister(),
      };

      const toolApi: any = (ctx as any).tool;
      if (toolApi && typeof toolApi.transform === "function") {
        await registerDisposable(
          cleanups,
          "durflow tool",
          async () =>
            toolApi.transform((editor: any) => {
              editor.add(createDurflowTool(toolRuntime));
            }),
          log,
        );
      } else {
        log("warn", "tool.transform unavailable; the durflow tool was not registered");
      }

      const commandApi: any = (ctx as any).command;
      const sessionApi: any = (ctx as any).session;
      const notify = async (sessionID: string, text: string): Promise<void> => {
        if (!sessionApi || typeof sessionApi.prompt !== "function") {
          log("warn", "session.prompt unavailable; command output was not delivered", { text: text.slice(0, 200) });
          return;
        }
        await sessionApi.prompt({
          sessionID,
          text: `[opencode-durflow]\n${text}\n\nRelay this Durflow result to the user concisely. Do not call tools unless the message explicitly asks you to continue work.`,
          delivery: "steer",
        });
      };
      if (commandApi && typeof commandApi.transform === "function") {
        const handler = createDurflowCommandHandler(toolRuntime, notify);
        await registerDisposable(
          cleanups,
          "durflow command",
          async () =>
            commandApi.transform((editor: any) => {
              editor.add({
                name: "durflow",
                description:
                  "Durflow durable workflows: status, ui, workflows, reload, start, list, get, signal, cancel, help (see /durflow help)",
                execute: async ({ sessionID, prompt }: any) => {
                  try {
                    await handler(sessionID, prompt?.text ?? "");
                  } catch (error) {
                    log("error", "durflow command failed", { error: String(error) });
                  }
                },
              });
            }),
          log,
        );
      } else {
        log("warn", "command.transform unavailable; /durflow command was not registered");
      }
    } catch (error) {
      log("error", "Durflow setup failed", {
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch {
          // ignore cleanup errors
        }
      }
      try {
        await runtime?.close({ abort: true });
      } catch {
        // ignore
      }
      return () => {};
    }

    let disposed = false;
    return async () => {
      if (disposed) return;
      disposed = true;
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          log("warn", "Cleanup failed", { error: String(error) });
        }
      }
      try {
        await api?.close();
      } catch (error) {
        log("warn", "Dashboard close failed", { error: String(error) });
      }
      try {
        await runtime?.close({ abort: true });
      } catch (error) {
        log("warn", "Runtime close failed", { error: String(error) });
      }
      log("info", "Durflow stopped");
    };
  },
};

export default opencodeDurflowPlugin;

// Public library API (usable from workflow files and programmatic consumers)
export { defineWorkflow, isWorkflowDefinition };
export type { WorkflowDefinition, WorkflowContext, WorkflowHandler } from "./workflows/types.js";
export { builtinWorkflows } from "./workflows/builtin.js";
export { loadWorkflowSet, loadWorkflowFiles, importWorkflowFile } from "./workflows/loader.js";
export { DurflowRuntime } from "./core/runtime.js";
export { DurflowStore } from "./core/store.js";
export { RunContext } from "./core/context.js";
export { createOpenCodeHost } from "./host/opencode.js";
export { startApiServer, createRequestHandler } from "./server.js";
export {
  createFileLifecycleBridge,
  createOpenCodeLifecycleBridge,
  listLifecycleRuns,
  readLifecycleRun,
  summarizeLifecycleRun,
  LIFECYCLE_RPC_ID,
} from "./integrations/lifecycle.js";
export type { LifecycleBridge, LifecycleRunSummary, LifecycleRunState, LifecycleStartOptions, LifecycleWaitOptions } from "./integrations/lifecycle.js";
export { renderDashboard, dashboardAssets } from "./ui/dashboard.js";
export { loadConfig, resolveConfig, projectConfigPath, DEFAULTS } from "./config.js";
export * from "./core/errors.js";
export type * from "./core/types.js";
export type * from "./host/types.js";
