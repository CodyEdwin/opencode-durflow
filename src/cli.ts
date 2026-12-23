#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { ConfigurationError } from "./core/errors.js";
import { PLUGIN_VERSION } from "./version.js";
import { formatTranscriptText } from "./host/transcript.js";

const DEFAULT_URL = "http://127.0.0.1:4319";
const HTTP_TIMEOUT_MS = 15_000;

interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
};

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | true>;
}

const BOOLEAN_FLAGS = new Set(["json", "wait", "no-wait", "help", "version", "open", "guided"]);
const VALUE_FLAGS = new Set(["url", "input", "input-file", "id", "timeout", "status", "workflow", "search", "limit", "payload", "payload-file", "reason", "target", "autonomy", "title", "session"]);

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const withoutPrefix = arg.slice(2);
    let name = withoutPrefix;
    let inlineValue: string | undefined;
    const eq = withoutPrefix.indexOf("=");
    if (eq >= 0) {
      name = withoutPrefix.slice(0, eq);
      inlineValue = withoutPrefix.slice(eq + 1);
    }
    if (BOOLEAN_FLAGS.has(name)) {
      if (inlineValue !== undefined) throw new ConfigurationError(`Flag --${name} does not take a value.`);
      flags[name] = true;
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      if (inlineValue !== undefined) {
        flags[name] = inlineValue;
        continue;
      }
      const next = argv[index + 1];
      if (next === undefined) throw new ConfigurationError(`Flag --${name} requires a value.`);
      flags[name] = next;
      index += 1;
      continue;
    }
    throw new ConfigurationError(`Unknown flag --${name}. Run \`durflow help\` for usage.`);
  }
  return { positionals, flags };
}

function flagString(parsed: ParsedArgs, name: string): string | undefined {
  const value = parsed.flags[name];
  return typeof value === "string" ? value : undefined;
}

function baseUrl(parsed: ParsedArgs): string {
  const raw = flagString(parsed, "url") ?? process.env.DURFLOW_URL ?? DEFAULT_URL;
  let url = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url;
}

class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

async function request<T = any>(base: string, path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers: options.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CliError(
      `Cannot reach Durflow at ${base}. Is OpenCode running with the opencode-durflow plugin? (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const text = await response.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    const message = data?.error?.message ?? `Request failed with HTTP ${response.status}`;
    const code = data?.error?.code ? ` [${data.error.code}]` : "";
    throw new CliError(`${message}${code} (${response.status})`);
  }
  return data as T;
}

function colorEnabled(): boolean {
  return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
}

function ansi(code: string, text: string): string {
  return colorEnabled() ? `\u001b[${code}m${text}\u001b[0m` : text;
}

function statusText(status: string): string {
  const codes: Record<string, string> = {
    pending: "35",
    running: "34",
    waiting: "33",
    completed: "32",
    failed: "31",
    cancelled: "90",
  };
  return ansi(codes[status] ?? "37", status.padEnd(9));
}

function printJson(io: CliIo, value: unknown): void {
  io.stdout(JSON.stringify(value, null, 2));
}

function usage(): string {
  return [
    `Durflow CLI v${PLUGIN_VERSION} — control the Durflow plugin from a terminal`,
    "",
    "Usage: durflow <command> [options]",
    "",
    "Connection:",
    "  --url <url>            Plugin API/dashboard URL (default: $DURFLOW_URL or http://127.0.0.1:4319)",
    "",
    "Commands:",
    "  status                 Runtime, worker and run counts",
    "  health                 Health check",
    "  workflows [--json]     List registered workflows",
    "  reload                 Reload workflow files",
    "  start <workflow> [--input <json>|--input-file <file>] [--id <id>] [--wait] [--timeout <ms>]",
    "                         Start a workflow run (add --wait to block until it finishes)",
    "  run <workflow> [--input <json>|--input-file <file>] [--id <id>] [--timeout <ms>]",
    "                         Start a run and wait for its result",
    "  list [--status <s>] [--workflow <w>] [--search <q>] [--limit <n>] [--json]",
    "  get <runId> [--json]   Inspect a run (aliases: show, inspect)",
    "  signal <runId> <name> [--payload <json>|--payload-file <file>]",
    "  cancel <runId> [--reason <text>]",
    "  lifecycle [runId] [--json]",
    "                         List opencode-lifecycle runs or inspect one",
    "  lifecycle-start <goal> [--target <implemented|released|operated>] [--autonomy <guided|autopilot>] [--guided] [--title <title>] [--json]",
    "                         Start a Lifecycle run (requires opencode-lifecycle >= 0.3.0)",
    "  transcript <runId> [--session <sessionID>] [--limit <n>] [--json]",
    "                         Print the agent chat log (thinking, text, tool calls/results)",
    "  lifecycle-transcript <runId> [--limit <n>] [--json]",
    "                         Print the agent chat log for an opencode-lifecycle run",
    "  ui [--open]            Print the dashboard URL (open in browser with --open)",
    "  version                Print version",
    "  help [command]         Show this help",
    "",
    "Examples:",
    "  durflow start durflow/approval --input '{\"request\":\"Deploy v1\"}'",
    "  durflow signal run_abc123 approval --payload '{\"approved\":true,\"approver\":\"me\"}'",
    "  durflow run durflow/echo --input '{\"message\":\"hi\"}'",
    "  durflow lifecycle",
    "  durflow lifecycle-start \"Add a README section\" --target implemented --guided",
    "  durflow transcript run_abc123 --limit 20",
    "  durflow lifecycle-transcript lc-20261223-abc",
  ].join("\n");
}

function readInputFile(path: string, label: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new ConfigurationError(`Could not read ${label} file "${path}": ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ConfigurationError(`${label} file "${path}" is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function resolveJsonOption(parsed: ParsedArgs, inlineName: string, fileFlag: string, fileLabel: string): unknown {
  const file = flagString(parsed, fileFlag);
  const inline = flagString(parsed, inlineName);
  if (file && inline !== undefined) throw new ConfigurationError(`Use either --${inlineName} or --${fileFlag}, not both.`);
  if (file) return readInputFile(file, fileLabel);
  if (inline === undefined) return undefined;
  try {
    return JSON.parse(inline);
  } catch (error) {
    throw new ConfigurationError(`--${inlineName} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function formatRunSummary(run: any): string {
  const lines = [
    `${ansi("1", run.id)}  ${statusText(run.status)}  ${run.workflow}`,
    `  created  ${new Date(run.createdAt).toISOString()}`,
    run.startedAt ? `  started  ${new Date(run.startedAt).toISOString()}` : undefined,
    run.finishedAt ? `  finished ${new Date(run.finishedAt).toISOString()}` : undefined,
  ];
  if (run.waitingFor) {
    lines.push(
      run.waitingFor.kind === "signal"
        ? `  waiting  signal "${run.waitingFor.name}"${run.waitingFor.description ? ` — ${run.waitingFor.description}` : ""}`
        : `  waiting  timer until ${new Date(run.waitingFor.dueAt).toISOString()}`,
    );
  }
  if (run.error) lines.push(`  error    ${run.error.name}: ${run.error.message}`);
  if (run.output !== undefined) lines.push(`  output   ${JSON.stringify(run.output)}`);
  return lines.filter(Boolean).join("\n");
}

async function waitForRun(base: string, runId: string, timeoutMs: number, io: CliIo, json: boolean): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "";
  let lastWaitNote = "";
  for (;;) {
    const detail = await request<any>(base, `/api/runs/${encodeURIComponent(runId)}`);
    const run = detail.run;
    if (!json && run.status !== lastStatus) {
      lastStatus = run.status;
      if (run.status === "running" || run.status === "waiting" || run.status === "pending") {
        io.stderr(`[durflow] ${run.id} is ${run.status}${run.waitingFor ? ` (${run.waitingFor.kind}: ${run.waitingFor.name ?? "timer"})` : ""}`);
      }
    }
    if (!json && run.status === "waiting" && run.waitingFor?.kind === "signal") {
      const note = `[durflow] waiting for signal "${run.waitingFor.name}". Send it with: durflow signal ${run.id} ${run.waitingFor.name} --payload '{"approved":true}'`;
      if (note !== lastWaitNote) {
        lastWaitNote = note;
        io.stderr(note);
      }
    }
    if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") return detail;
    if (Date.now() > deadline) {
      throw new CliError(`Timed out waiting for run ${runId} (last status: ${run.status}).`, 2);
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
}

function parseTimeout(parsed: ParsedArgs, fallback = 600_000): number {
  const raw = flagString(parsed, "timeout");
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new ConfigurationError("--timeout must be a non-negative number of milliseconds.");
  return Math.trunc(value);
}

async function commandWorkflows(base: string, parsed: ParsedArgs, io: CliIo): Promise<number> {
  const data = await request<any>(base, "/api/workflows");
  if (parsed.flags.json) {
    printJson(io, data);
    return 0;
  }
  if (!data.workflows.length) io.stdout("No workflows registered.");
  for (const wf of data.workflows) {
    io.stdout(`${ansi("1", wf.name)}${wf.builtIn ? ansi("90", " [built-in]") : ""}`);
    if (wf.description) io.stdout(`  ${wf.description}`);
    if (wf.source) io.stdout(`  ${ansi("90", wf.source)}`);
    if (wf.inputExample !== undefined) io.stdout(`  example input: ${JSON.stringify(wf.inputExample)}`);
  }
  if (data.errors?.length) {
    io.stderr("");
    io.stderr(`Workflow load errors (${data.errors.length}):`);
    for (const item of data.errors) io.stderr(`  - ${item.file}: ${item.error}`);
  }
  return 0;
}

async function commandStatus(base: string, parsed: ParsedArgs, io: CliIo): Promise<number> {
  const stats = await request<any>(base, "/api/stats");
  const health = await request<any>(base, "/api/health");
  if (parsed.flags.json) {
    printJson(io, { health, stats });
    return 0;
  }
  io.stdout(`Durflow ${health.version} · project ${health.projectName}`);
  io.stdout(`Worker ${stats.worker.instanceId} · ${stats.worker.started ? ansi("32", "online") : ansi("33", "stopped")} · active ${stats.active}/${stats.worker.maxConcurrentRuns} · lease ${stats.worker.leaseMs}ms`);
  io.stdout(`Workflows: ${stats.workflows}${stats.workflowErrors ? ` · ${stats.workflowErrors} load error(s)` : ""}`);
  const c = stats.counts ?? {};
  io.stdout(`Runs: ${c.total ?? 0} total · running ${c.running ?? 0} · waiting ${c.waiting ?? 0} · pending ${c.pending ?? 0} · completed ${c.completed ?? 0} · failed ${c.failed ?? 0} · cancelled ${c.cancelled ?? 0}`);
  io.stdout(`Dashboard: ${base}`);
  return 0;
}

async function commandList(base: string, parsed: ParsedArgs, io: CliIo): Promise<number> {
  const params = new URLSearchParams();
  const status = flagString(parsed, "status");
  const workflow = flagString(parsed, "workflow");
  const search = flagString(parsed, "search");
  const limit = flagString(parsed, "limit");
  if (status) params.set("status", status);
  if (workflow) params.set("workflow", workflow);
  if (search) params.set("search", search);
  if (limit) {
    if (!/^\d+$/.test(limit)) throw new ConfigurationError("--limit must be a positive integer.");
    params.set("limit", limit);
  }
  const data = await request<any>(base, `/api/runs?${params.toString()}`);
  if (parsed.flags.json) {
    printJson(io, data);
    return 0;
  }
  if (!data.runs.length) {
    io.stdout("No runs match.");
    return 0;
  }
  const rows = data.runs.map((run: any) => ({
    id: run.id,
    workflow: run.workflow,
    status: run.status,
    created: new Date(run.createdAt).toISOString(),
    waiting: run.waitingFor?.kind === "signal" ? `signal:${run.waitingFor.name}` : run.waitingFor?.kind === "timer" ? "timer" : "",
  }));
  const widths = {
    id: Math.max(2, ...rows.map((r: any) => r.id.length)),
    workflow: Math.max(8, ...rows.map((r: any) => r.workflow.length)),
    created: 20,
    waiting: Math.max(0, ...rows.map((r: any) => r.waiting.length)),
  };
  if (!colorEnabled()) {
    io.stdout(`${"ID".padEnd(widths.id)}  ${"STATUS".padEnd(9)}  ${"WORKFLOW".padEnd(widths.workflow)}  CREATED`);
    for (const row of rows) io.stdout(`${row.id.padEnd(widths.id)}  ${row.status.padEnd(9)}  ${row.workflow.padEnd(widths.workflow)}  ${row.created}${row.waiting ? `  (${row.waiting})` : ""}`);
  } else {
    io.stdout(`${ansi("1", "ID".padEnd(widths.id))}  ${ansi("1", "STATUS".padEnd(9))}  ${ansi("1", "WORKFLOW".padEnd(widths.workflow))}  ${ansi("1", "CREATED")}`);
    for (const row of rows) io.stdout(`${row.id.padEnd(widths.id)}  ${statusText(row.status)}  ${row.workflow.padEnd(widths.workflow)}  ${row.created}${row.waiting ? `  ${ansi("33", `(${row.waiting})`)}` : ""}`);
  }
  if (data.total > data.runs.length) io.stdout(ansi("90", `Showing ${data.runs.length} of ${data.total} runs.`));
  return 0;
}

async function commandGet(base: string, parsed: ParsedArgs, io: CliIo): Promise<number> {
  const runId = parsed.positionals[1];
  if (!runId) throw new ConfigurationError("Usage: durflow get <runId>");
  const detail = await request<any>(base, `/api/runs/${encodeURIComponent(runId)}`);
  if (parsed.flags.json) {
    printJson(io, detail);
    return 0;
  }
  io.stdout(formatRunSummary(detail.run));
  io.stdout("");
  io.stdout(ansi("1", "Input"));
  io.stdout(JSON.stringify(detail.run.input, null, 2));
  if (detail.run.waitingFor?.kind === "signal") {
    io.stdout("");
    io.stdout(ansi("33", `Waiting for signal "${detail.run.waitingFor.name}"`));
    io.stdout(`  Durflow: durflow signal ${runId} ${detail.run.waitingFor.name} --payload '{"approved":true}'`);
  }
  if (detail.operations?.length) {
    io.stdout("");
    io.stdout(ansi("1", `Operations (${detail.operations.length})`));
    for (const op of detail.operations) {
      const result = op.error
        ? ansi("31", `${op.error.name}: ${op.error.message}`)
        : op.result !== undefined
          ? JSON.stringify(op.result).slice(0, 140)
          : op.status;
      io.stdout(`  #${op.seq} ${op.kind} "${op.name}" ${op.status} (attempts ${op.attempts}) — ${result}`);
    }
  }
  if (detail.signals?.length) {
    io.stdout("");
    io.stdout(ansi("1", `Signals (${detail.signals.length})`));
    for (const signal of detail.signals) {
      io.stdout(`  #${signal.id} ${signal.name} ${signal.consumedSeq !== undefined ? "consumed" : "queued"} payload=${JSON.stringify(signal.payload)}`);
    }
  }
  if (detail.events?.length) {
    io.stdout("");
    io.stdout(ansi("1", `Events (${detail.events.length})`));
    for (const event of detail.events.slice(-20)) {
      io.stdout(`  ${new Date(event.createdAt).toISOString()} ${event.type}${event.data ? ` ${JSON.stringify(event.data).slice(0, 120)}` : ""}`);
    }
  }
  return 0;
}

function transcriptLimit(parsed: ParsedArgs): number {
  const raw = flagString(parsed, "limit");
  if (raw === undefined) return 50;
  if (!/^\d+$/.test(raw)) throw new ConfigurationError("--limit must be a non-negative integer (0 shows all messages).");
  const value = Number(raw);
  return value === 0 ? 0 : Math.min(200, value);
}

async function main(argv: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs(argv);
  const command = parsed.positionals[0];
  if (parsed.flags.version || command === "version") {
    io.stdout(`durflow ${PLUGIN_VERSION}`);
    return 0;
  }
  if (parsed.flags.help || !command || command === "help") {
    io.stdout(usage());
    return 0;
  }
  const base = baseUrl(parsed);

  switch (command) {
    case "health": {
      const health = await request<any>(base, "/api/health");
      if (parsed.flags.json) printJson(io, health);
      else io.stdout(`${health.ok ? "ok" : "unknown"} · Durflow ${health.version} · worker ${health.worker?.instanceId ?? "?"} · project ${health.projectName}`);
      return 0;
    }
    case "status":
      return commandStatus(base, parsed, io);
    case "workflows":
      return commandWorkflows(base, parsed, io);
    case "reload": {
      const data = await request<any>(base, "/api/workflows/reload", { method: "POST", body: {} });
      if (parsed.flags.json) printJson(io, data);
      else {
        io.stdout(`Reloaded: ${data.workflows.length} workflow(s) (${data.counts?.user ?? 0} user, ${data.counts?.builtin ?? 0} built-in).`);
        for (const item of data.errors ?? []) io.stderr(`Load error: ${item.file}: ${item.error}`);
      }
      return 0;
    }
    case "ui": {
      if (parsed.flags.json) printJson(io, { url: base });
      else io.stdout(base);
      if (parsed.flags.open) {
        const { spawn } = await import("node:child_process");
        const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
        const args = process.platform === "win32" ? ["/c", "start", "", base] : [base];
        try {
          const child = spawn(opener, args, { detached: true, stdio: "ignore" });
          child.unref();
        } catch (error) {
          io.stderr(`Could not open browser: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return 0;
    }
    case "start":
    case "run": {
      const workflow = parsed.positionals[1];
      if (!workflow) throw new ConfigurationError(`Usage: durflow ${command} <workflow> [--input <json>]`);
      if (parsed.positionals.length > 2) throw new ConfigurationError(`Unexpected argument "${parsed.positionals[2]}". Quote JSON input and pass it with --input or --input-file.`);
      const input = resolveJsonOption(parsed, "input", "input-file", "Input");
      const id = flagString(parsed, "id");
      const body: Record<string, unknown> = { workflow };
      if (input !== undefined) body.input = input;
      if (id) body.id = id;
      const created = await request<any>(base, "/api/runs", { method: "POST", body });
      const run = created.run;
      const shouldWait = command === "run" || parsed.flags.wait === true;
      if (!shouldWait || parsed.flags["no-wait"]) {
        if (parsed.flags.json) printJson(io, created);
        else {
          io.stdout(`Started run ${run.id} (${run.workflow}).`);
          io.stdout(`Inspect: durflow get ${run.id}`);
          io.stdout(`Dashboard: ${base}/#/runs/${encodeURIComponent(run.id)}`);
        }
        return 0;
      }
      const timeoutMs = parseTimeout(parsed);
      const detail = await waitForRun(base, run.id, timeoutMs, io, Boolean(parsed.flags.json));
      const finalRun = detail.run;
      if (parsed.flags.json) {
        printJson(io, detail);
      } else {
        io.stdout(formatRunSummary(finalRun));
      }
      if (finalRun.status === "completed") return 0;
      if (!parsed.flags.json) {
        io.stderr(ansi("31", `Run ${finalRun.id} ${finalRun.status}${finalRun.error ? `: ${finalRun.error.message}` : ""}`));
      }
      return 1;
    }
    case "lifecycle": {
      const lifecycleRunId = parsed.positionals[1];
      if (lifecycleRunId) {
        if (parsed.positionals.length > 2) throw new ConfigurationError("Usage: durflow lifecycle [runId]");
        const detail = await request<any>(base, `/api/lifecycle/runs/${encodeURIComponent(lifecycleRunId)}`);
        if (parsed.flags.json) {
          printJson(io, detail);
        } else {
          const summary = detail.summary;
          const p = summary.progress;
          io.stdout(`${summary.id} · ${summary.title} · ${summary.status} · phase ${summary.phase}`);
          io.stdout(`Goal: ${summary.goal}`);
          io.stdout(`Target: ${summary.target} · autonomy ${summary.autonomy}${summary.sessionID ? ` · session ${summary.sessionID}` : ""}`);
          io.stdout(
            `Progress: tasks ${p.tasksDone}/${p.tasksTotal}${p.tasksDoing ? ` (+${p.tasksDoing} doing)` : ""} · criteria ${p.criteriaMet}/${p.criteriaTotal} · evidence ${p.evidenceCount} (${p.evidencePassed} pass, ${p.evidenceFailed} fail) · findings open ${p.findingsOpen}/${p.findingsTotal} · decisions ${p.decisions}`,
          );
          if (summary.phases?.length) {
            io.stdout(`Phases: ${summary.phases.map((step: any) => `${step.label}${step.state === "current" ? " (current)" : step.state === "done" ? " ✓" : ""}`).join(" → ")}`);
          }
          if (summary.statusReason) io.stdout(`Reason: ${summary.statusReason}`);
          if (summary.pendingApproval?.gate) io.stdout(`Pending approval: ${summary.pendingApproval.gate}`);
          const artifacts = Object.keys(detail.artifacts ?? {});
          if (artifacts.length) io.stdout(`Artifacts: ${artifacts.join(", ")}`);
          io.stdout(`Dashboard: ${base}/#/lifecycle/${encodeURIComponent(summary.id)}`);
        }
        return 0;
      }
      if (parsed.positionals.length > 1) throw new ConfigurationError("Usage: durflow lifecycle [runId]");
      const data = await request<any>(base, "/api/lifecycle/runs");
      if (parsed.flags.json) {
        printJson(io, data);
        return 0;
      }
      const runs = data.runs ?? [];
      io.stdout(`Lifecycle runs: ${runs.length} · integration ${data.canStart ? "RPC start available" : "read-only"}`);
      if (!runs.length) {
        io.stdout("No lifecycle runs found.");
        return 0;
      }
      for (const run of runs) {
        io.stdout(
          `- ${run.id}  ${statusText(run.status)}  ${run.phase}  ${run.title}  (tasks ${run.progress.tasksDone}/${run.progress.tasksTotal}, criteria ${run.progress.criteriaMet}/${run.progress.criteriaTotal})`,
        );
      }
      io.stdout(`Dashboard: ${base}/#/lifecycle`);
      return 0;
    }
    case "lifecycle-start": {
      const goal = parsed.positionals.slice(1).join(" ").trim();
      if (!goal) throw new ConfigurationError("Usage: durflow lifecycle-start <goal> [--target <implemented|released|operated>] [--autonomy <guided|autopilot>] [--guided] [--title <title>]");
      const body: Record<string, unknown> = { goal };
      const target = flagString(parsed, "target");
      const autonomy = flagString(parsed, "autonomy") ?? (parsed.flags.guided ? "guided" : undefined);
      const title = flagString(parsed, "title");
      if (target !== undefined) body.target = target;
      if (autonomy !== undefined) body.autonomy = autonomy;
      if (title !== undefined) body.title = title;
      const result = await request<any>(base, "/api/lifecycle/runs", { method: "POST", body });
      if (parsed.flags.json) {
        printJson(io, result);
        return 0;
      }
      const run = result.run;
      io.stdout(`Started lifecycle run ${result.runId} (${run.autonomy}, target ${run.target})${result.existing ? " [already existed]" : ""}.`);
      io.stdout(`Session: ${result.sessionID}`);
      if (result.message) io.stdout(result.message);
      io.stdout(`Dashboard: ${base}/#/lifecycle/${encodeURIComponent(result.runId)}`);
      return 0;
    }
    case "transcript": {
      const runId = parsed.positionals[1];
      if (!runId) throw new ConfigurationError("Usage: durflow transcript <runId> [--session <sessionID>] [--limit <n>] [--json]");
      if (parsed.positionals.length > 2) throw new ConfigurationError(`Unexpected argument "${parsed.positionals[2]}".`);
      const limit = transcriptLimit(parsed);
      const sessionID = flagString(parsed, "session");
      const data = await request<any>(base, `/api/runs/${encodeURIComponent(runId)}/transcript`);
      if (parsed.flags.json) {
        printJson(io, data);
        return 0;
      }
      const entries = data.transcripts || [];
      if (entries.length === 0) {
        io.stdout(`No agent transcript recorded for run ${runId} yet.`);
        io.stdout(`Dashboard: ${base}/#/runs/${encodeURIComponent(runId)}`);
        return 0;
      }
      let entry: any = null;
      if (sessionID) {
        entry = entries.find((item: any) => item.sessionID === sessionID) || null;
        if (!entry) {
          throw new CliError(
            `No transcript for session "${sessionID}" in run ${runId}. Available: ${entries.map((item: any) => item.sessionID).join(", ")}.`,
          );
        }
      } else {
        entry = entries.find((item: any) => item.active) || entries[0];
      }
      const transcript = entry.transcript || {};
      io.stdout(
        `${runId} · ${entry.kind} ${entry.name} · session ${entry.sessionID} · ${entry.active ? "LIVE" : entry.operationStatus}${entry.lifecycleRunId ? ` · lifecycle ${entry.lifecycleRunId}` : ""}`,
      );
      io.stdout(
        `Agent chat: ${transcript.status} · ${(transcript.messages || []).length} of ${transcript.totalMessages || 0} message(s)${transcript.truncated ? " · earlier content hidden" : ""}`,
      );
      if (entries.length > 1) {
        io.stdout(`Sessions: ${entries.map((item: any) => `${item.sessionID} (${item.kind}${item.active ? ", live" : ""})`).join(", ")}`);
      }
      io.stdout(`Dashboard: ${base}/#/runs/${encodeURIComponent(runId)}`);
      io.stdout("");
      io.stdout(formatTranscriptText(transcript, { limit, maxChars: 20_000 }) || "(no messages yet)");
      return 0;
    }
    case "lifecycle-transcript": {
      const runId = parsed.positionals[1];
      if (!runId) throw new ConfigurationError("Usage: durflow lifecycle-transcript <runId> [--limit <n>] [--json]");
      if (parsed.positionals.length > 2) throw new ConfigurationError(`Unexpected argument "${parsed.positionals[2]}".`);
      const limit = transcriptLimit(parsed);
      const data = await request<any>(base, `/api/lifecycle/runs/${encodeURIComponent(runId)}/transcript`);
      if (parsed.flags.json) {
        printJson(io, data);
        return 0;
      }
      const transcript = data.transcript || {};
      io.stdout(
        `Lifecycle run ${data.lifecycleRunId || runId} · session ${data.sessionID || "?"} · ${data.lifecycleStatus || "unknown"}${data.phase ? ` · phase ${data.phase}` : ""}`,
      );
      io.stdout(
        `Agent chat: ${transcript.status || "unknown"} · ${(transcript.messages || []).length} of ${transcript.totalMessages || 0} message(s)${transcript.truncated ? " · earlier content hidden" : ""}`,
      );
      io.stdout(`Dashboard: ${base}/#/lifecycle/${encodeURIComponent(runId)}`);
      io.stdout("");
      io.stdout(formatTranscriptText(transcript, { limit, maxChars: 20_000 }) || "(no messages yet)");
      return 0;
    }
    case "list":
      return commandList(base, parsed, io);
    case "get":
    case "show":
    case "inspect":
      return commandGet(base, parsed, io);
    case "signal": {
      const runId = parsed.positionals[1];
      const name = parsed.positionals[2];
      if (!runId || !name) throw new ConfigurationError("Usage: durflow signal <runId> <name> [--payload <json> | --payload-file <file>]");
      const payload = resolveJsonOption(parsed, "payload", "payload-file", "Payload");
      const body: Record<string, unknown> = { name };
      if (payload !== undefined) body.payload = payload;
      const result = await request<any>(base, `/api/runs/${encodeURIComponent(runId)}/signal`, { method: "POST", body });
      if (parsed.flags.json) printJson(io, result);
      else io.stdout(`Delivered signal "${result.signal.name}" (#${result.signal.id}) to ${result.run.id}. Run status: ${result.run.status}.`);
      return 0;
    }
    case "cancel": {
      const runId = parsed.positionals[1];
      if (!runId) throw new ConfigurationError("Usage: durflow cancel <runId> [--reason <text>]");
      const reason = flagString(parsed, "reason");
      const body: Record<string, unknown> = {};
      if (reason) body.reason = reason;
      const result = await request<any>(base, `/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body });
      if (parsed.flags.json) printJson(io, result);
      else io.stdout(result.immediate ? `Run ${result.run.id} cancelled.` : `Cancellation requested for ${result.run.id}; it stops at the next durable boundary.`);
      return 0;
    }
    default:
      throw new ConfigurationError(`Unknown command "${command}". Run \`durflow help\` for usage.`);
  }
}

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  try {
    return await main(argv, io);
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr(error.message);
      return error.exitCode;
    }
    if (error instanceof ConfigurationError) {
      io.stderr(error.message);
      return 2;
    }
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const isDirectRun = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    return /(?:^|[/\\])cli\.(?:ts|js|mjs)$/.test(entry);
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}

export { usage as cliUsage };
