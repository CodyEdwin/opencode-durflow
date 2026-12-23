import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename } from "node:path";
import {
  ConfigurationError,
  DurflowError,
  RunConflictError,
  RunNotFoundError,
  WorkflowNotFoundError,
  WorkflowValidationError,
} from "./core/errors.js";
import type { DurflowRuntime, RuntimeLogLevel } from "./core/runtime.js";
import type { EventRecord, RunStatus } from "./core/types.js";
import type { WorkflowLoadError } from "./workflows/loader.js";
import { renderDashboard } from "./ui/dashboard.js";
import {
  createFileLifecycleBridge,
  isLifecycleRunId,
  normalizeLifecycleStartOptions,
  type LifecycleBridge,
} from "./integrations/lifecycle.js";

export interface WorkflowStatusInfo {
  errors: WorkflowLoadError[];
  files: string[];
  userCount: number;
  builtinCount: number;
}

export interface ApiServerOptions {
  runtime: DurflowRuntime;
  host: string;
  port: number;
  projectDirectory: string;
  projectName?: string;
  version: string;
  /** Maximum number of consecutive ports tried when the preferred one is busy. */
  maxPortAttempts?: number;
  getWorkflowStatus?: () => WorkflowStatusInfo;
  reloadWorkflows?: () => Promise<WorkflowStatusInfo>;
  /** opencode-lifecycle integration bridge; defaults to a read-only file bridge. */
  lifecycle?: LifecycleBridge;
  logger?: (level: RuntimeLogLevel, message: string, meta?: Record<string, unknown>) => void;
}

export interface ApiServerHandle {
  url: string;
  host: string;
  port: number;
  server: Server;
  close: () => Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const KNOWN_STATUSES: ReadonlyArray<RunStatus> = [
  "pending",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
];

const BODY_LIMIT_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function securityHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...extra,
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, securityHeaders({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }));
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: string, message: string, details?: unknown): void {
  const error: Record<string, unknown> = { code, message };
  if (details !== undefined) error.details = details;
  sendJson(res, status, { error });
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(
    200,
    securityHeaders({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    }),
  );
  res.end(html);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: HttpError) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > BODY_LIMIT_BYTES) {
        fail(new HttpError(413, "payload_too_large", `Request body exceeds ${BODY_LIMIT_BYTES} bytes.`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      if (size === 0) {
        resolve({});
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        const parsed = JSON.parse(text);
        if (!isRecord(parsed)) {
          reject(new HttpError(400, "invalid_body", "Request body must be a JSON object."));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, "invalid_json", "Request body must be valid JSON."));
      }
    });
    req.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

function assertAllowedKeys(body: Record<string, any>, allowed: string[]): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(body).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    throw new HttpError(400, "invalid_body", `Unknown field(s): ${unknown.join(", ")}. Allowed: ${allowed.join(", ")}.`);
  }
}

function parseNonNegativeInt(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function decodeParam(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "invalid_path", "Path contains an invalid URL-encoded segment.");
  }
}

function mapError(error: unknown): { status: number; code: string; message: string; details?: unknown } {
  if (error instanceof HttpError) {
    return { status: error.status, code: error.code, message: error.message, details: error.details };
  }
  if (error instanceof RunNotFoundError) return { status: 404, code: error.code, message: error.message };
  if (error instanceof WorkflowNotFoundError) return { status: 404, code: error.code, message: error.message };
  if (error instanceof RunConflictError) return { status: 409, code: error.code, message: error.message };
  if (error instanceof WorkflowValidationError) return { status: 400, code: error.code, message: error.message };
  if (error instanceof ConfigurationError) return { status: 500, code: error.code, message: error.message };
  if (error instanceof DurflowError) {
    if (error.code === "runtime_closed") return { status: 503, code: error.code, message: error.message };
    if (error.code === "lifecycle_unavailable") return { status: 501, code: error.code, message: error.message };
    if (error.code === "lifecycle_invalid") return { status: 400, code: error.code, message: error.message };
    if (error.code === "lifecycle_conflict") return { status: 409, code: error.code, message: error.message };
    if (error.code === "lifecycle_not_found") return { status: 404, code: error.code, message: error.message };
    if (error.code === "transcript_unavailable") return { status: 501, code: error.code, message: error.message };
    if (
      error.code === "invalid_request" ||
      error.code === "invalid_run_id" ||
      error.code === "invalid_signal" ||
      error.code === "invalid_sleep" ||
      error.code === "invalid_step" ||
      error.code === "invalid_generate" ||
      error.code === "invalid_agent" ||
      error.code === "serialization_error"
    ) {
      return { status: 400, code: error.code, message: error.message };
    }
    return { status: 500, code: error.code, message: error.message };
  }
  if (error instanceof SyntaxError) return { status: 400, code: "invalid_json", message: error.message };
  return {
    status: 500,
    code: "internal_error",
    message: error instanceof Error ? error.message : String(error),
  };
}

/** Build the request handler separately so tests can mount it or inspect behavior. */
export function createRequestHandler(
  options: ApiServerOptions,
  sseClients: Set<() => void>,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { runtime } = options;
  const projectName = options.projectName ?? basename(options.projectDirectory) ?? "project";
  const log = options.logger ?? (() => undefined);
  const lifecycle = options.lifecycle ?? createFileLifecycleBridge(options.projectDirectory);
  const html = renderDashboard({ projectName, version: options.version });
  const startedAt = Date.now();

  const workflowPayload = () => {
    const status = options.getWorkflowStatus?.() ?? { errors: [], files: [], userCount: 0, builtinCount: 0 };
    return {
      workflows: runtime.listWorkflows(),
      errors: status.errors,
      files: status.files,
      counts: { user: status.userCount, builtin: status.builtinCount },
    };
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    const query = url.searchParams;

    if (method === "OPTIONS") {
      res.writeHead(204, securityHeaders());
      res.end();
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      if (method !== "GET") throw new HttpError(405, "method_not_allowed", "Use GET for the dashboard.");
      sendHtml(res, html);
      return;
    }

    if (pathname === "/favicon.ico") {
      res.writeHead(204, securityHeaders());
      res.end();
      return;
    }

    if (!pathname.startsWith("/api/")) {
      throw new HttpError(404, "not_found", `No route for ${method} ${pathname}.`);
    }

    const allowedMethods: Record<string, string[]> = {
      "/api/health": ["GET"],
      "/api/stats": ["GET"],
      "/api/workflows": ["GET"],
      "/api/workflows/reload": ["POST"],
      "/api/runs": ["GET", "POST"],
      "/api/lifecycle/runs": ["GET", "POST"],
    };
    if (allowedMethods[pathname] && !allowedMethods[pathname].includes(method)) {
      throw new HttpError(
        405,
        "method_not_allowed",
        `Method ${method} is not allowed for ${pathname}. Allowed: ${allowedMethods[pathname].join(", ")}.`,
      );
    }

    if (pathname === "/api/health" && method === "GET") {
      sendJson(res, 200, {
        ok: true,
        name: "opencode-durflow",
        version: options.version,
        projectName,
        startedAt,
        uptimeMs: Date.now() - startedAt,
        worker: runtime.getStats().worker,
      });
      return;
    }

    if (pathname === "/api/stats" && method === "GET") {
      sendJson(res, 200, { ...runtime.getStats(), workflowErrors: options.getWorkflowStatus?.().errors.length ?? 0 });
      return;
    }

    if (pathname === "/api/workflows" && method === "GET") {
      sendJson(res, 200, workflowPayload());
      return;
    }

    if (pathname === "/api/workflows/reload" && method === "POST") {
      if (!options.reloadWorkflows) {
        throw new HttpError(501, "reload_unavailable", "Workflow reload is not available in this server mode.");
      }
      await options.reloadWorkflows();
      sendJson(res, 200, workflowPayload());
      return;
    }

    if (pathname === "/api/lifecycle/runs" && method === "GET") {
      const runs = lifecycle.list();
      const counts: Record<string, number> = { total: runs.length, active: 0, "awaiting-approval": 0, paused: 0, blocked: 0, done: 0, abandoned: 0 };
      for (const run of runs) counts[run.status] = (counts[run.status] ?? 0) + 1;
      sendJson(res, 200, {
        runs,
        total: runs.length,
        counts,
        canStart: lifecycle.canStart === true && typeof lifecycle.startExternal === "function",
        artifactDir: lifecycle.artifactDir,
      });
      return;
    }

    if (pathname === "/api/lifecycle/runs" && method === "POST") {
      const body = await readJsonBody(req);
      assertAllowedKeys(body, ["goal", "target", "autonomy", "title"]);
      if (typeof body.goal !== "string" || !body.goal.trim()) {
        throw new HttpError(400, "invalid_body", "Field `goal` must be a non-empty string.");
      }
      if (body.target !== undefined && typeof body.target !== "string") {
        throw new HttpError(400, "invalid_body", "Field `target` must be a string when provided.");
      }
      if (body.autonomy !== undefined && typeof body.autonomy !== "string") {
        throw new HttpError(400, "invalid_body", "Field `autonomy` must be a string when provided.");
      }
      if (body.title !== undefined && typeof body.title !== "string") {
        throw new HttpError(400, "invalid_body", "Field `title` must be a string when provided.");
      }
      const opts = normalizeLifecycleStartOptions({
        goal: body.goal,
        target: body.target,
        autonomy: body.autonomy,
        title: body.title,
      });
      if (!lifecycle.canStart || typeof lifecycle.startExternal !== "function") {
        throw new HttpError(
          501,
          "lifecycle_unavailable",
          "Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0) loaded with cross-plugin RPC. Listing and inspecting existing Lifecycle runs works read-only.",
        );
      }
      const started = await lifecycle.startExternal(opts);
      sendJson(res, 201, started);
      return;
    }

    const lifecycleMatch = pathname.match(/^\/api\/lifecycle\/runs\/([^/]+)(?:\/(transcript))?$/);
    if (lifecycleMatch) {
      if (method !== "GET") {
        throw new HttpError(405, "method_not_allowed", `Method ${method} is not allowed for ${pathname}. Allowed: GET.`);
      }
      const runId = decodeParam(lifecycleMatch[1]);
      if (!isLifecycleRunId(runId)) {
        throw new HttpError(400, "invalid_run_id", "Lifecycle run id contains invalid characters.");
      }
      const detail = lifecycle.get(runId);
      if (!detail) throw new HttpError(404, "lifecycle_not_found", `Lifecycle run "${runId}" was not found.`);
      if (lifecycleMatch[2] === "transcript") {
        const sessionID =
          (typeof detail.run.sessionID === "string" && detail.run.sessionID) ||
          (typeof detail.summary.sessionID === "string" && detail.summary.sessionID) ||
          undefined;
        if (!sessionID) {
          throw new HttpError(404, "session_not_found", `Lifecycle run "${runId}" has no OpenCode session bound yet.`);
        }
        if (typeof lifecycle.readSessionTranscript !== "function") {
          throw new HttpError(
            501,
            "transcript_unavailable",
            "Live Lifecycle transcripts require the OpenCode session bridge. Start OpenCode with the opencode-lifecycle plugin (>=0.3.0) instead of a read-only file reader.",
          );
        }
        let transcript;
        try {
          transcript = await lifecycle.readSessionTranscript(sessionID);
        } catch (error) {
          if (error instanceof DurflowError && error.code === "transcript_unavailable") {
            throw new HttpError(501, "transcript_unavailable", error.message);
          }
          throw error;
        }
        sendJson(res, 200, {
          lifecycleRunId: runId,
          sessionID,
          lifecycleStatus: detail.summary.status,
          phase: detail.summary.phase,
          updatedAt: Date.now(),
          transcript,
        });
        return;
      }
      sendJson(res, 200, { ...detail, artifactDir: lifecycle.artifactDir });
      return;
    }

    if (pathname === "/api/runs" && method === "POST") {
      const body = await readJsonBody(req);
      assertAllowedKeys(body, ["workflow", "input", "id", "metadata"]);
      if (typeof body.workflow !== "string" || !body.workflow.trim()) {
        throw new HttpError(400, "invalid_body", "Field `workflow` must be a non-empty string.");
      }
      if (body.id !== undefined && typeof body.id !== "string") {
        throw new HttpError(400, "invalid_body", "Field `id` must be a string when provided.");
      }
      if (body.metadata !== undefined && !(body.metadata === null || isRecord(body.metadata))) {
        throw new HttpError(400, "invalid_body", "Field `metadata` must be an object when provided.");
      }
      const run = runtime.createRun({
        workflow: body.workflow.trim(),
        input: body.input,
        id: body.id,
        metadata: body.metadata ?? undefined,
      });
      sendJson(res, 201, { run });
      return;
    }

    if (pathname === "/api/runs" && method === "GET") {
      const statuses = query
        .getAll("status")
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter(Boolean);
      for (const status of statuses) {
        if (!KNOWN_STATUSES.includes(status as RunStatus)) {
          throw new HttpError(400, "invalid_query", `Unknown status "${status}". Valid: ${KNOWN_STATUSES.join(", ")}.`);
        }
      }
      const workflow = query.get("workflow")?.trim() || undefined;
      const search = query.get("search")?.trim() || undefined;
      const limit = parseNonNegativeInt(query.get("limit"), 100, 1, 500);
      const offset = parseNonNegativeInt(query.get("offset"), 0, 0, 1_000_000);
      const result = runtime.listRuns({
        status: statuses.length ? (statuses as RunStatus[]) : undefined,
        workflow,
        search,
        limit,
        offset,
      });
      sendJson(res, 200, {
        runs: result.runs,
        total: result.total,
        limit,
        offset,
        counts: runtime.store.counts(),
      });
      return;
    }

    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)(?:\/(signal|cancel|events|transcript))?$/);
    if (runMatch) {
      const runId = decodeParam(runMatch[1]);
      const action = runMatch[2];

      if (!action && method === "GET") {
        const detail = runtime.getRunDetail(runId);
        const workflow = runtime.getWorkflow(detail.run.workflow);
        sendJson(res, 200, { ...detail, workflowDescription: workflow?.description });
        return;
      }

      if (action === "transcript" && method === "GET") {
        const result = await runtime.getRunTranscripts(runId);
        sendJson(res, 200, result);
        return;
      }

      if (action === "signal" && method === "POST") {
        const body = await readJsonBody(req);
        assertAllowedKeys(body, ["name", "payload"]);
        if (typeof body.name !== "string" || !body.name.trim()) {
          throw new HttpError(400, "invalid_body", "Field `name` must be a non-empty string.");
        }
        const result = runtime.sendSignal(runId, body.name, body.payload);
        sendJson(res, 200, result);
        return;
      }

      if (action === "cancel" && method === "POST") {
        const body = await readJsonBody(req);
        assertAllowedKeys(body, ["reason"]);
        if (body.reason !== undefined && typeof body.reason !== "string") {
          throw new HttpError(400, "invalid_body", "Field `reason` must be a string when provided.");
        }
        const result = runtime.cancel(runId, body.reason);
        sendJson(res, 200, result);
        return;
      }

      if (action === "events" && method === "GET") {
        runtime.requireRun(runId);
        const afterId = parseNonNegativeInt(
          query.get("after") ?? req.headers["last-event-id"]?.toString() ?? null,
          0,
          0,
          Number.MAX_SAFE_INTEGER,
        );
        res.writeHead(
          200,
          securityHeaders({
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          }),
        );
        res.write("retry: 2000\n\n");
        let lastSent = afterId;
        const terminalEvents = new Set(["run.completed", "run.failed", "run.cancelled"]);
        const send = (event: EventRecord) => {
          if (event.runId !== runId || event.id <= lastSent) return;
          lastSent = event.id;
          try {
            res.write(`id: ${event.id}\nevent: durflow\ndata: ${JSON.stringify(event)}\n\n`);
          } catch {
            cleanup();
            return;
          }
          if (terminalEvents.has(event.type)) cleanup();
        };
        const unsubscribe = runtime.subscribe(send);
        let closed = false;
        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(ping);
          unsubscribe();
          sseClients.delete(cleanup);
          try {
            res.end();
          } catch {
            // already closed
          }
        };
        const ping = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            cleanup();
          }
        }, 15_000);
        (ping as unknown as { unref?: () => void }).unref?.();
        sseClients.add(cleanup);
        req.on("close", cleanup);
        res.on("error", cleanup);
        req.on("aborted", cleanup);
        try {
          for (const event of runtime.getRunEvents(runId, afterId)) send(event);
        } catch {
          cleanup();
          try {
            res.end();
          } catch {
            // ignore
          }
        }
        // Keep the connection open; new events stream via runtime.subscribe.
        return;
      }

      throw new HttpError(405, "method_not_allowed", `Method ${method} is not allowed for ${pathname}.`);
    }

    throw new HttpError(404, "not_found", `No route for ${method} ${pathname}.`);
  }

  return async (req, res) => {
    try {
      await handle(req, res);
    } catch (error) {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // ignore
        }
        return;
      }
      const mapped = mapError(error);
      if (mapped.status >= 500) {
        log("error", "API request failed", {
          method: req.method,
          url: req.url,
          code: mapped.code,
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        });
      }
      sendError(res, mapped.status, mapped.code, mapped.message, mapped.details);
    }
  };
}

async function listen(server: Server, port: number, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/** Start the embedded HTTP API + web UI, incrementing the port on conflicts. */
export async function startApiServer(options: ApiServerOptions): Promise<ApiServerHandle> {
  const maxAttempts = Math.max(1, Math.trunc(options.maxPortAttempts ?? 20));
  const sseClients = new Set<() => void>();
  const handler = createRequestHandler(options, sseClients);
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const desiredPort = options.port === 0 ? 0 : options.port + attempt;
    const server = createServer((req, res) => {
      void handler(req, res);
    });
    try {
      await listen(server, desiredPort, options.host);
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : desiredPort;
      const hostForUrl = options.host.includes(":") ? `[${options.host}]` : options.host;
      const url = `http://${hostForUrl}:${actualPort}`;
      let closing: Promise<void> | undefined;
      return {
        url,
        host: options.host,
        port: actualPort,
        server,
        close: () => {
          if (closing) return closing;
          closing = new Promise<void>((resolve) => {
            for (const cleanup of Array.from(sseClients)) cleanup();
            (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
            server.close(() => resolve());
          });
          return closing;
        },
      };
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException)?.code;
      try {
        server.close();
      } catch {
        // not listening yet
      }
      if (code !== "EADDRINUSE" || options.port === 0) throw error;
    }
  }
  const error = lastError instanceof Error ? lastError : new Error(String(lastError));
  throw new ConfigurationError(
    `Could not bind the Durflow dashboard on ${options.host}:${options.port}-${options.port + maxAttempts - 1}: ${error.message}`,
  );
}
