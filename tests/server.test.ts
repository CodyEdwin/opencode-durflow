import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { startApiServer, type ApiServerHandle, type WorkflowStatusInfo } from "../src/server.js";
import { dashboardAssets, renderDashboard } from "../src/ui/dashboard.js";
import type { DurflowRuntime } from "../src/core/runtime.js";
import { DurflowError } from "../src/core/errors.js";
import { createFileLifecycleBridge, type LifecycleBridge } from "../src/integrations/lifecycle.js";
import { createTestRuntime, tempDir, tempProject, type TestEnv } from "./helpers.js";

interface Fixture {
  env: TestEnv;
  handle: ApiServerHandle;
  base: string;
  status: WorkflowStatusInfo;
  setStatus: (next: WorkflowStatusInfo) => void;
  close: () => Promise<void>;
}

async function startFixture(options: {
  projectName?: string;
  directory?: string;
  reloadWorkflows?: (runtime: DurflowRuntime, setStatus: (next: WorkflowStatusInfo) => void) => Promise<WorkflowStatusInfo>;
  omitReload?: boolean;
  lifecycle?: LifecycleBridge;
} = {}): Promise<Fixture> {
  const env = createTestRuntime({ pollIntervalMs: 20, directory: options.directory });
  env.runtime.registerMany([
    {
      name: "demo/echo",
      description: "Echo workflow",
      inputExample: { message: "hello" },
      async handler(ctx, input) {
        return ctx.step("echo", () => ({ echoed: input?.message ?? null }));
      },
    },
    {
      name: "demo/approval",
      description: "Approval workflow",
      inputExample: { request: "ship" },
      async handler(ctx) {
        return ctx.signal("approval", { description: "Approve the thing?" });
      },
    },
    {
      name: "demo/fail",
      description: "Failing workflow",
      async handler() {
        throw new Error("kaboom");
      },
    },
    {
      name: "demo/slow",
      description: "Timer workflow",
      async handler(ctx) {
        return ctx.sleep(60_000);
      },
    },
  ]);
  let status: WorkflowStatusInfo = { errors: [], files: ["demo.ts"], userCount: 4, builtinCount: 0 };
  const handle = await startApiServer({
    runtime: env.runtime,
    host: "127.0.0.1",
    port: 0,
    projectDirectory: env.directory,
    projectName: options.projectName ?? "test-project",
    version: "9.9.9",
    getWorkflowStatus: () => status,
    lifecycle: options.lifecycle,
    reloadWorkflows: options.omitReload
      ? undefined
      : async () => {
          if (options.reloadWorkflows) {
            status = await options.reloadWorkflows(env.runtime, (next) => {
              status = next;
            });
          } else {
            env.runtime.register({ name: "demo/reloaded", description: "Reloaded workflow", handler: async () => "reloaded" });
            status = { errors: [], files: ["demo.ts", "reloaded.ts"], userCount: 5, builtinCount: 0 };
          }
          return status;
        },
  });
  return {
    env,
    handle,
    base: handle.url,
    status,
    setStatus: (next) => {
      status = next;
    },
    close: async () => {
      await handle.close();
      await env.runtime.close();
    },
  };
}

async function jsonFetch(base: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${base}${path}`, init);
  const text = await response.text();
  let body: any = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  return { response, status: response.status, headers: response.headers, body };
}

function postJson(payload: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) };
}

describe("dashboard rendering", () => {
  test("renderDashboard produces a complete escaped HTML shell", () => {
    const html = renderDashboard({ projectName: '<script>alert("x")</script>', version: "1.2.3" });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<title>Durflow · Durable Execution for AI Agents</title>");
    expect(html).toContain('id="view"');
    expect(html).toContain('id="modal-root"');
    expect(html).toContain("Durable execution for AI agents");
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).toContain("window.__DURFLOW_CONFIG__ = ");
    expect(html).toContain('"version":"1.2.3"');
    expect(html).toContain("\\u003cscript>alert(");
  });

  test("embedded CSS and JS contain no HTML terminators and the JS parses", () => {
    const { css, js } = dashboardAssets();
    expect(css.length).toBeGreaterThan(2000);
    expect(js.length).toBeGreaterThan(8000);
    expect(css).not.toContain("</style");
    expect(js).not.toContain("</script");
    // Parsing the IIFE catches syntax errors in the inline dashboard bundle.
    expect(() => new Function(js)).not.toThrow();
    for (const marker of [
      "function api(",
      "function handleRoute(",
      "function refreshRuns(",
      "function refreshDetail(",
      "function openStartModal(",
      "function openSignalModal(",
      "function quickApproval(",
      "/api/runs",
      "approve-run",
      "detail-tab",
      "worker-pill",
    ]) {
      expect(js).toContain(marker);
    }
  });
});

describe("dashboard route and headers", () => {
  test("serves the dashboard HTML with security headers", async () => {
    const fx = await startFixture({ projectName: "my-demo" });
    try {
      const result = await jsonFetch(fx.base, "/");
      expect(result.status).toBe(200);
      expect(result.headers.get("content-type")).toContain("text/html");
      expect(result.headers.get("x-content-type-options")).toBe("nosniff");
      expect(result.headers.get("access-control-allow-origin")).toBe("*");
      expect(result.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(result.body).toContain("Durflow");
      expect(result.body).toContain('"projectName":"my-demo"');
      const index = await jsonFetch(fx.base, "/index.html");
      expect(index.status).toBe(200);
      const favicon = await fetch(`${fx.base}/favicon.ico`);
      expect(favicon.status).toBe(204);
      await favicon.text();
    } finally {
      await fx.close();
    }
  });

  test("OPTIONS preflight, unknown routes and malformed URLs behave", async () => {
    const fx = await startFixture();
    try {
      const options = await fetch(`${fx.base}/api/runs`, { method: "OPTIONS" });
      expect(options.status).toBe(204);
      expect(options.headers.get("access-control-allow-methods")).toContain("GET, POST, OPTIONS");
      await options.text();

      const unknown = await jsonFetch(fx.base, "/api/does-not-exist");
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe("not_found");

      const nonApi = await jsonFetch(fx.base, "/somewhere-else");
      expect(nonApi.status).toBe(404);
      expect(nonApi.body.error.code).toBe("not_found");

      const markdown = await jsonFetch(fx.base, "/readme.md");
      expect(markdown.status).toBe(404);

      const postRoot = await jsonFetch(fx.base, "/", { method: "POST" });
      expect(postRoot.status).toBe(405);
      expect(postRoot.body.error.code).toBe("method_not_allowed");

      const badEncoding = await jsonFetch(fx.base, "/api/runs/%E0%A4%A");
      expect(badEncoding.status).toBe(400);
      expect(badEncoding.body.error.code).toBe("invalid_path");
    } finally {
      await fx.close();
    }
  });
});

describe("health, stats, workflows API", () => {
  test("health, stats and workflows report runtime and workflow status", async () => {
    const fx = await startFixture();
    try {
      const health = await jsonFetch(fx.base, "/api/health");
      expect(health.status).toBe(200);
      expect(health.headers.get("cache-control")).toBe("no-store");
      expect(health.body).toMatchObject({
        ok: true,
        name: "opencode-durflow",
        version: "9.9.9",
        projectName: "test-project",
        worker: { instanceId: "test-worker", started: false },
      });
      expect(typeof health.body.uptimeMs).toBe("number");

      const stats = await jsonFetch(fx.base, "/api/stats");
      expect(stats.status).toBe(200);
      expect(stats.body.counts).toEqual({
        total: 0,
        pending: 0,
        running: 0,
        waiting: 0,
        completed: 0,
        failed: 0,
        cancelled: 0,
      });
      expect(stats.body.workflows).toBe(4);
      expect(stats.body.worker.maxConcurrentRuns).toBe(4);
      expect(stats.body.workflowErrors).toBe(0);

      fx.setStatus({
        errors: [{ file: "/p/.opencode/durflow/workflows/broken.ts", error: "SyntaxError: bad" }],
        files: ["a.ts"],
        userCount: 4,
        builtinCount: 2,
      });
      const workflows = await jsonFetch(fx.base, "/api/workflows");
      expect(workflows.status).toBe(200);
      expect(workflows.body.workflows.map((wf: any) => wf.name)).toEqual([
        "demo/approval",
        "demo/echo",
        "demo/fail",
        "demo/slow",
      ]);
      expect(workflows.body.workflows.find((wf: any) => wf.name === "demo/echo")).toEqual({
        name: "demo/echo",
        description: "Echo workflow",
        inputExample: { message: "hello" },
        builtIn: false,
        source: undefined,
      });
      expect(workflows.body.counts).toEqual({ user: 4, builtin: 2 });
      expect(workflows.body.files).toEqual(["a.ts"]);
      expect(workflows.body.errors).toHaveLength(1);
      expect((await jsonFetch(fx.base, "/api/stats")).body.workflowErrors).toBe(1);
    } finally {
      await fx.close();
    }
  });

  test("workflow reload endpoint invokes the callback, reports errors and handles absence", async () => {
    const fx = await startFixture({
      reloadWorkflows: async (runtime, setStatus) => {
        runtime.register({ name: "demo/custom-reload", description: "custom", handler: async () => "ok" });
        const next = { errors: [], files: ["x.ts"], userCount: 5, builtinCount: 0 };
        setStatus(next);
        return next;
      },
    });
    try {
      const reload = await jsonFetch(fx.base, "/api/workflows/reload", postJson({}));
      expect(reload.status).toBe(200);
      expect(reload.body.workflows.map((wf: any) => wf.name)).toContain("demo/custom-reload");
      expect(reload.body.counts).toEqual({ user: 5, builtin: 0 });
      expect(reload.body.files).toEqual(["x.ts"]);
      expect((await jsonFetch(fx.base, "/api/workflows/reload")).status).toBe(405);
    } finally {
      await fx.close();
    }
    const noReload = await startFixture({ omitReload: true });
    try {
      const response = await jsonFetch(noReload.base, "/api/workflows/reload", postJson({}));
      expect(response.status).toBe(501);
      expect(response.body.error.code).toBe("reload_unavailable");
    } finally {
      await noReload.close();
    }
  });
});

describe("runs API", () => {
  test("creates a run with validation and returns details, operations, events and signals", async () => {
    const fx = await startFixture();
    try {
      const badJson = await jsonFetch(fx.base, "/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not json",
      });
      expect(badJson.status).toBe(400);
      expect(badJson.body.error.code).toBe("invalid_json");

      const arrayBody = await jsonFetch(fx.base, "/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "[]",
      });
      expect(arrayBody.status).toBe(400);
      expect(arrayBody.body.error.code).toBe("invalid_body");

      const emptyBody = await jsonFetch(fx.base, "/api/runs", { method: "POST" });
      expect(emptyBody.status).toBe(400);
      expect(emptyBody.body.error.code).toBe("invalid_body");

      const missingWorkflow = await jsonFetch(fx.base, "/api/runs", postJson({ input: {} }));
      expect(missingWorkflow.status).toBe(400);
      expect(missingWorkflow.body.error.message).toContain("workflow");

      const unknownWorkflow = await jsonFetch(fx.base, "/api/runs", postJson({ workflow: "nope/nope" }));
      expect(unknownWorkflow.status).toBe(404);
      expect(unknownWorkflow.body.error.code).toBe("workflow_not_found");

      const unknownField = await jsonFetch(fx.base, "/api/runs", postJson({ workflow: "demo/echo", bogus: 1 }));
      expect(unknownField.status).toBe(400);
      expect(unknownField.body.error.message).toContain("bogus");

      const badId = await jsonFetch(fx.base, "/api/runs", postJson({ workflow: "demo/echo", id: 5 }));
      expect(badId.status).toBe(400);
      expect(badId.body.error.message).toContain("id");

      const badIdChars = await jsonFetch(fx.base, "/api/runs", postJson({ workflow: "demo/echo", id: "bad id!" }));
      expect(badIdChars.status).toBe(400);
      expect(badIdChars.body.error.code).toBe("invalid_run_id");

      const badMetadata = await jsonFetch(fx.base, "/api/runs", postJson({ workflow: "demo/echo", metadata: [1, 2] }));
      expect(badMetadata.status).toBe(400);
      expect(badMetadata.body.error.message).toContain("metadata");

      const created = await jsonFetch(
        fx.base,
        "/api/runs",
        postJson({ workflow: "demo/echo", input: { message: "hi" }, id: "run_api", metadata: { source: "test" } }),
      );
      expect(created.status).toBe(201);
      expect(created.body.run).toMatchObject({
        id: "run_api",
        workflow: "demo/echo",
        status: "pending",
        input: { message: "hi" },
        metadata: { source: "test" },
      });

      const duplicate = await jsonFetch(fx.base, "/api/runs", postJson({ workflow: "demo/echo", id: "run_api" }));
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe("run_conflict");

      const pendingDetail = await jsonFetch(fx.base, "/api/runs/run_api");
      expect(pendingDetail.status).toBe(200);
      expect(pendingDetail.body.run.status).toBe("pending");
      expect(pendingDetail.body.operations).toEqual([]);
      expect(pendingDetail.body.events.map((event: any) => event.type)).toEqual(["run.created"]);
      expect(pendingDetail.body.signals).toEqual([]);
      expect(pendingDetail.body.workflowDescription).toBe("Echo workflow");

      await fx.env.runtime.drain();
      const detail = await jsonFetch(fx.base, "/api/runs/run_api");
      expect(detail.status).toBe(200);
      expect(detail.body.run.status).toBe("completed");
      expect(detail.body.run.output).toEqual({ echoed: "hi" });
      expect(detail.body.operations).toHaveLength(1);
      expect(detail.body.operations[0]).toMatchObject({ kind: "step", name: "echo", status: "completed", result: { echoed: "hi" } });
      expect(detail.body.events.map((event: any) => event.type)).toEqual([
        "run.created",
        "run.started",
        "step.started",
        "step.completed",
        "run.completed",
      ]);

      const missing = await jsonFetch(fx.base, "/api/runs/does-not-exist");
      expect(missing.status).toBe(404);
      expect(missing.body.error.code).toBe("run_not_found");

      const method = await jsonFetch(fx.base, "/api/runs/run_api", postJson({}));
      expect(method.status).toBe(405);
      expect(method.body.error.code).toBe("method_not_allowed");

      // Request bodies above the limit are rejected with 413.
      const huge = "x".repeat(1_100_000);
      const tooBig = await jsonFetch(fx.base, "/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workflow: "demo/echo", input: huge }),
      });
      expect(tooBig.status).toBe(413);
      expect(tooBig.body.error.code).toBe("payload_too_large");
    } finally {
      await fx.close();
    }
  });

  test("lists runs with filters, search, pagination and counts", async () => {
    const fx = await startFixture();
    try {
      fx.env.runtime.createRun({ workflow: "demo/echo", id: "r_echo", input: { message: "needle" } });
      fx.env.runtime.createRun({ workflow: "demo/approval", id: "r_approval", input: { request: "approve" } });
      fx.env.runtime.createRun({ workflow: "demo/slow", id: "r_slow", input: { tag: "wait" } });
      fx.env.runtime.createRun({ workflow: "demo/fail", id: "r_fail", input: {} });
      fx.env.clock.advance(1);
      await fx.env.runtime.drain();

      const all = await jsonFetch(fx.base, "/api/runs");
      expect(all.status).toBe(200);
      expect(all.body.total).toBe(4);
      expect(all.body.runs).toHaveLength(4);
      // demo/approval waits on a signal; demo/slow waits on a timer.
      expect(all.body.counts).toEqual({
        total: 4,
        pending: 0,
        running: 0,
        waiting: 2,
        completed: 1,
        failed: 1,
        cancelled: 0,
      });

      const waiting = await jsonFetch(fx.base, "/api/runs?status=waiting");
      expect(waiting.body.runs.map((run: any) => run.id).sort()).toEqual(["r_approval", "r_slow"]);
      expect(waiting.body.total).toBe(2);

      const completed = await jsonFetch(fx.base, "/api/runs?status=completed");
      expect(completed.body.runs.map((run: any) => run.id)).toEqual(["r_echo"]);

      const multi = await jsonFetch(fx.base, "/api/runs?status=waiting,completed");
      expect(multi.body.total).toBe(3);

      const byWorkflow = await jsonFetch(fx.base, "/api/runs?workflow=demo/approval");
      expect(byWorkflow.body.runs.map((run: any) => run.id)).toEqual(["r_approval"]);

      const bySearch = await jsonFetch(fx.base, "/api/runs?search=needle");
      expect(bySearch.body.runs.map((run: any) => run.id)).toEqual(["r_echo"]);

      const paged = await jsonFetch(fx.base, "/api/runs?limit=2&offset=1");
      expect(paged.body.runs).toHaveLength(2);
      expect(paged.body.limit).toBe(2);
      expect(paged.body.offset).toBe(1);
      expect(paged.body.total).toBe(4);

      const invalidStatus = await jsonFetch(fx.base, "/api/runs?status=weird");
      expect(invalidStatus.status).toBe(400);
      expect(invalidStatus.body.error.code).toBe("invalid_query");

      const invalidLimit = await jsonFetch(fx.base, "/api/runs?limit=abc&offset=xyz");
      expect(invalidLimit.status).toBe(200);
      expect(invalidLimit.body.limit).toBe(100);
      expect(invalidLimit.body.offset).toBe(0);
    } finally {
      await fx.close();
    }
  });

  test("signals approve waiting workflows and reject finished runs", async () => {
    const fx = await startFixture();
    try {
      fx.env.runtime.createRun({ workflow: "demo/approval", id: "run_ap", input: { request: "ship" } });
      await fx.env.runtime.drain();
      expect((await jsonFetch(fx.base, "/api/runs/run_ap")).body.run.waitingFor).toEqual({
        kind: "signal",
        name: "approval",
        description: "Approve the thing?",
      });

      const missingName = await jsonFetch(fx.base, "/api/runs/run_ap/signal", postJson({}));
      expect(missingName.status).toBe(400);
      const unknownField = await jsonFetch(fx.base, "/api/runs/run_ap/signal", postJson({ name: "approval", x: 1 }));
      expect(unknownField.status).toBe(400);
      const missingRun = await jsonFetch(fx.base, "/api/runs/nope/signal", postJson({ name: "approval" }));
      expect(missingRun.status).toBe(404);

      const sent = await jsonFetch(
        fx.base,
        "/api/runs/run_ap/signal",
        postJson({ name: "approval", payload: { approved: true, approver: "api" } }),
      );
      expect(sent.status).toBe(200);
      expect(sent.body.signal).toMatchObject({ name: "approval", payload: { approved: true, approver: "api" } });
      expect(sent.body.run.status).toBe("pending");
      expect(sent.body.run.waitingFor).toBeUndefined();

      await fx.env.runtime.drain();
      const detail = await jsonFetch(fx.base, "/api/runs/run_ap");
      expect(detail.body.run.status).toBe("completed");
      expect(detail.body.run.output).toEqual({ approved: true, approver: "api" });
      expect(detail.body.signals[0].consumedSeq).toBe(0);

      const afterFinish = await jsonFetch(fx.base, "/api/runs/run_ap/signal", postJson({ name: "approval" }));
      expect(afterFinish.status).toBe(409);
      expect(afterFinish.body.error.code).toBe("run_conflict");
    } finally {
      await fx.close();
    }
  });

  test("cancellation API handles pending, waiting, invalid and missing runs", async () => {
    const fx = await startFixture();
    try {
      fx.env.runtime.createRun({ workflow: "demo/echo", id: "run_cancel_pending" });
      const cancelled = await jsonFetch(fx.base, "/api/runs/run_cancel_pending/cancel", postJson({ reason: "not needed" }));
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.immediate).toBe(true);
      expect(cancelled.body.run.status).toBe("cancelled");
      expect(cancelled.body.run.error.message).toBe("not needed");

      const again = await jsonFetch(fx.base, "/api/runs/run_cancel_pending/cancel", postJson({}));
      expect(again.status).toBe(409);
      const missing = await jsonFetch(fx.base, "/api/runs/missing/cancel", postJson({}));
      expect(missing.status).toBe(404);
      const badReason = await jsonFetch(fx.base, "/api/runs/run_cancel_pending/cancel", postJson({ reason: 5 }));
      expect(badReason.status).toBe(400);
      const badField = await jsonFetch(fx.base, "/api/runs/run_cancel_pending/cancel", postJson({ nope: true }));
      expect(badField.status).toBe(400);

      fx.env.runtime.createRun({ workflow: "demo/approval", id: "run_cancel_waiting" });
      await fx.env.runtime.drain();
      const cancelWaiting = await jsonFetch(fx.base, "/api/runs/run_cancel_waiting/cancel", postJson({}));
      expect(cancelWaiting.status).toBe(200);
      expect(cancelWaiting.body.immediate).toBe(true);
      expect(cancelWaiting.body.run.error.message).toBe("Run was cancelled.");
    } finally {
      await fx.close();
    }
  });
});

describe("SSE event stream", () => {
  test("streams historical and live events and closes cleanly", async () => {
    const fx = await startFixture();
    const controller = new AbortController();
    try {
      fx.env.runtime.createRun({ workflow: "demo/approval", id: "run_sse" });
      await fx.env.runtime.drain();
      const response = await fetch(`${fx.base}/api/runs/run_sse/events?after=0`, { signal: controller.signal });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const readUntil = async (needle: string) => {
        for (let i = 0; i < 50 && !buffer.includes(needle); i += 1) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
        }
        expect(buffer).toContain(needle);
      };
      await readUntil("run.suspended");

      // Live event arrives after the stream opened.
      fx.env.runtime.sendSignal("run_sse", "approval", { approved: true });
      await readUntil("signal.received");
      const dataLines = buffer
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)));
      expect(dataLines.length).toBeGreaterThanOrEqual(2);
      const ids = dataLines.map((event) => event.id);
      expect([...ids].sort((a, b) => a - b)).toEqual(ids);
      expect(new Set(ids).size).toBe(ids.length);
      expect(dataLines.every((event) => event.runId === "run_sse")).toBe(true);
      expect(dataLines.map((event) => event.type)).toContain("run.created");
      expect(dataLines.map((event) => event.type)).toContain("signal.received");
      expect(buffer).toContain("event: durflow");
    } finally {
      controller.abort();
      await fx.close();
    }
  });

  test("rejects SSE for unknown runs and supports Last-Event-ID style after parameter", async () => {
    const fx = await startFixture();
    try {
      const missing = await jsonFetch(fx.base, "/api/runs/nope/events");
      expect(missing.status).toBe(404);
      fx.env.runtime.createRun({ workflow: "demo/echo", id: "run_sse_after" });
      await fx.env.runtime.drain();
      const events = fx.env.runtime.getRunEvents("run_sse_after");
      const afterId = events[2].id;
      const controller = new AbortController();
      const response = await fetch(`${fx.base}/api/runs/run_sse_after/events?after=${afterId}`, { signal: controller.signal });
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (let i = 0; i < 20 && !buffer.includes("run.completed"); i += 1) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      controller.abort();
      const ids = buffer
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)).id);
      expect(ids.length).toBeGreaterThanOrEqual(2);
      expect(ids.every((id) => id > afterId)).toBe(true);
    } finally {
      await fx.close();
    }
  });

  test("SSE closes automatically after a terminal run event", async () => {
    const fx = await startFixture();
    try {
      fx.env.runtime.createRun({ workflow: "demo/echo", id: "run_sse_done", input: { message: "done" } });
      await fx.env.runtime.drain();
      const response = await fetch(`${fx.base}/api/runs/run_sse_done/events`);
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let done = false;
      for (let i = 0; i < 40; i += 1) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SSE did not close after terminal event")), 1500)),
        ]);
        buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });
        if (chunk.done) {
          done = true;
          break;
        }
      }
      expect(done).toBe(true);
      expect(buffer).toContain("run.completed");
      expect(buffer.trim().endsWith("}")).toBe(true);
    } finally {
      await fx.close();
    }
  });

  test("closing the server ends open SSE connections quickly", async () => {
    const fx = await startFixture();
    fx.env.runtime.createRun({ workflow: "demo/approval", id: "run_sse_open" });
    await fx.env.runtime.drain();
    const controller = new AbortController();
    const response = await fetch(`${fx.base}/api/runs/run_sse_open/events`, { signal: controller.signal });
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    const started = Date.now();
    await Promise.race([
      fx.close(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("close hung on open SSE")), 2000)),
    ]);
    expect(Date.now() - started).toBeLessThan(1500);
    controller.abort();
  });
});

describe("port selection", () => {
  test("increments to the next free port when the preferred one is busy", async () => {
    const blocker: Server = createServer((_req, res) => {
      res.writeHead(200);
      res.end("busy");
    });
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const address = blocker.address();
    const busyPort = typeof address === "object" && address ? address.port : 0;
    const env = createTestRuntime();
    try {
      const handle = await startApiServer({
        runtime: env.runtime,
        host: "127.0.0.1",
        port: busyPort,
        maxPortAttempts: 20,
        projectDirectory: tempDir(),
        projectName: "port-test",
        version: "1.0.0",
      });
      expect(handle.port).not.toBe(busyPort);
      expect(handle.port).toBeGreaterThan(busyPort);
      const response = await fetch(`${handle.url}/api/health`);
      expect(response.status).toBe(200);
      const health = (await response.json()) as any;
      expect(health.projectName).toBe("port-test");
      await handle.close();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      await env.runtime.close();
    }
  });
});

describe("lifecycle integration API", () => {
  function writeLifecycleRun(dir: string, id: string, extra: Record<string, unknown> = {}) {
    const runDir = join(dir, ".opencode", "lifecycle", "runs", id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "state.json"),
      JSON.stringify({
        version: 1,
        id,
        title: `Lifecycle ${id}`,
        goal: "Ship the thing",
        target: "implemented",
        autonomy: "autopilot",
        status: "active",
        phase: "build",
        directory: dir,
        sessionID: "ses_lc",
        createdAt: "2026-12-23T10:00:00.000Z",
        updatedAt: "2026-12-23T10:05:00.000Z",
        tasks: [{ id: "t1", title: "Do work", status: "doing" }],
        criteria: [{ id: "c1", text: "Works", status: "open" }],
        evidence: [],
        findings: [],
        decisions: [],
        transitions: [{ from: "plan", to: "build" }],
        ...extra,
      }),
      "utf8",
    );
    writeFileSync(join(runDir, "plan.md"), `# Plan ${id}\n`, "utf8");
    writeFileSync(join(runDir, "review.md"), `# Review ${id}\n`, "utf8");
  }

  test("GET /api/lifecycle/runs and /:id expose on-disk lifecycle runs read-only by default", async () => {
    const fx = await startFixture();
    try {
      writeLifecycleRun(fx.env.directory, "lc_api_1");
      writeLifecycleRun(fx.env.directory, "lc_api_2", { status: "done", phase: "review", updatedAt: "2026-12-23T11:00:00.000Z" });

      const listRes = await fetch(`${fx.base}/api/lifecycle/runs`);
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as any;
      expect(list.canStart).toBe(false);
      expect(list.total).toBe(2);
      expect(list.counts).toMatchObject({ total: 2, active: 1, done: 1 });
      expect(list.artifactDir).toBe(join(fx.env.directory, ".opencode", "lifecycle"));
      expect(list.runs.map((r: any) => r.id)).toEqual(["lc_api_2", "lc_api_1"]);
      expect(list.runs[1]).toMatchObject({ id: "lc_api_1", title: "Lifecycle lc_api_1", status: "active", phase: "build", target: "implemented", autonomy: "autopilot" });

      const detailRes = await fetch(`${fx.base}/api/lifecycle/runs/lc_api_1`);
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as any;
      expect(detail.run.goal).toBe("Ship the thing");
      expect(detail.summary.progress.tasksTotal).toBe(1);
      expect(Object.keys(detail.artifacts).sort()).toEqual(["plan.md", "review.md"]);
      expect(detail.artifactDir).toBe(list.artifactDir);

      const missing = await fetch(`${fx.base}/api/lifecycle/runs/lc_missing`);
      expect(missing.status).toBe(404);
      expect(((await missing.json()) as any).error.code).toBe("lifecycle_not_found");

      const badId = await fetch(`${fx.base}/api/lifecycle/runs/bad%20id`);
      expect(badId.status).toBe(400);
      expect(((await badId.json()) as any).error.code).toBe("invalid_run_id");

      const wrongMethod = await fetch(`${fx.base}/api/lifecycle/runs/lc_api_1`, { method: "POST", body: "{}" });
      expect(wrongMethod.status).toBe(405);
      const wrongCollection = await fetch(`${fx.base}/api/lifecycle/runs`, { method: "PUT", body: "{}" });
      expect(wrongCollection.status).toBe(405);

      const start = await fetch(`${fx.base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "Add tests" }),
      });
      expect(start.status).toBe(501);
      const startBody = (await start.json()) as any;
      expect(startBody.error.code).toBe("lifecycle_unavailable");
      expect(startBody.error.message).toContain("opencode-lifecycle");

      // Invalid body is rejected before checking start availability.
      const invalid = await fetch(`${fx.base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "" }),
      });
      expect(invalid.status).toBe(400);
      expect(((await invalid.json()) as any).error.code).toBe("invalid_body");
    } finally {
      await fx.close();
    }
  });

  test("POST /api/lifecycle/runs validates input and delegates to the lifecycle bridge", async () => {
    const calls: any[] = [];
    const startImpl = { behavior: "ok" as "ok" | "conflict" | "unavailable" | "error" };
    const bridge: LifecycleBridge = {
      directory: "/tmp/project",
      artifactDir: "/tmp/project/.opencode/lifecycle",
      canStart: true,
      list: () => [],
      get: () => undefined,
      startExternal: async (input) => {
        calls.push(input);
        if (startImpl.behavior === "conflict") throw new DurflowError("Session already has lifecycle run lc_1", { code: "lifecycle_conflict" });
        if (startImpl.behavior === "unavailable") throw new DurflowError("RPC unavailable", { code: "lifecycle_unavailable" });
        if (startImpl.behavior === "error") throw new DurflowError("start exploded", { code: "lifecycle_error" });
        return {
          runId: "lc_started",
          sessionID: "ses_bg_1",
          run: {
            id: "lc_started",
            title: "Start via API",
            goal: input.goal,
            status: "active",
            phase: "plan",
            target: input.target ?? "released",
            autonomy: input.autonomy ?? "autopilot",
            progress: {
              tasksDone: 0, tasksDoing: 0, tasksTodo: 0, tasksSkipped: 0, tasksTotal: 0,
              criteriaMet: 0, criteriaTotal: 0, evidenceCount: 0, evidencePassed: 0, evidenceFailed: 0,
              findingsOpen: 0, findingsTotal: 0, decisions: 0, transitions: 0, debugRounds: 0,
            },
            phases: [{ id: "plan", label: "Plan", state: "current" }],
            debug: undefined,
          },
          message: "Started lifecycle run lc_started",
          existing: false,
        };
      },
    };
    const fx = await startFixture({ lifecycle: bridge });
    try {
      const initial = (await (await fetch(`${fx.base}/api/lifecycle/runs`)).json()) as any;
      expect(initial.canStart).toBe(true);

      const res = await fetch(`${fx.base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "  Ship it  ", target: "implemented", autonomy: "guided", title: "T" }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as any;
      expect(body).toMatchObject({ runId: "lc_started", sessionID: "ses_bg_1", existing: false, message: "Started lifecycle run lc_started" });
      expect(calls).toEqual([{ goal: "Ship it", target: "implemented", autonomy: "guided", title: "T" }]);

      startImpl.behavior = "conflict";
      const conflict = await fetch(`${fx.base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "Again" }),
      });
      expect(conflict.status).toBe(409);
      expect(((await conflict.json()) as any).error.code).toBe("lifecycle_conflict");

      startImpl.behavior = "unavailable";
      const unavailable = await fetch(`${fx.base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "Again" }),
      });
      expect(unavailable.status).toBe(501);
      expect(((await unavailable.json()) as any).error.code).toBe("lifecycle_unavailable");

      startImpl.behavior = "error";
      const failed = await fetch(`${fx.base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "Again" }),
      });
      expect(failed.status).toBe(500);
      expect(((await failed.json()) as any).error.message).toBe("start exploded");

      const before = calls.length;
      for (const [payload, status, code] of [
        [{ goal: "x", target: "nope" }, 400, "lifecycle_invalid"],
        [{ goal: "x", autonomy: "auto" }, 400, "lifecycle_invalid"],
        [{ goal: "x", title: 5 }, 400, "invalid_body"],
        [{ goal: 5 }, 400, "invalid_body"],
        [{ goal: "x", extra: true }, 400, "invalid_body"],
        [{ target: "implemented" }, 400, "invalid_body"],
      ] as Array<[Record<string, unknown>, number, string]>) {
        const response = await fetch(`${fx.base}/api/lifecycle/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        expect(response.status).toBe(status);
        expect(((await response.json()) as any).error.code).toBe(code);
      }
      expect(calls.length).toBe(before);
    } finally {
      await fx.close();
    }
  });

  test("dashboard includes the Lifecycle view, nav and lifecycle JS handlers", async () => {
    const html = renderDashboard({ projectName: "p", version: "9.9.9" });
    expect(html).toContain('data-nav="lifecycle" href="#/lifecycle"');
    expect(html).toContain("Lifecycle runs");
    const assets = dashboardAssets();
    expect(assets.js).toContain("function refreshLifecycle()");
    expect(assets.js).toContain("function buildLifecycleDetailHtml(data)");
    expect(assets.js).toContain("function submitLifecycleStartForm(event)");
    expect(assets.js).toContain("lifecycle-start-form");
    expect(assets.css).toContain(".phase-step.current");
    expect(assets.css).toContain(".badge.awaiting-approval");
    expect(assets.js).toContain("'/api/lifecycle/runs'");
    expect(assets.js).toContain("function renderTranscriptMessages(");
    expect(assets.js).toContain("function renderLifecycleTranscriptBody()");
    expect(assets.js).toContain("/api/runs/");
    expect(assets.js).toContain("/transcript");
    expect(assets.js).toContain("Agent activity");
    expect(assets.css).toContain(".chat-tool");
    expect(assets.css).toContain(".chat-live-dot");
    // Regression: the detail render guard must include the selected artifact so artifact tabs re-render,
    // and route changes reset the selection.
    expect(assets.js).toContain("JSON.stringify([data.run, data.summary, data.artifacts, state.lifecycle.artifact])");
    expect(assets.js).toContain("state.lifecycle.artifact = '';");
    expect(assets.js).toContain("if (!state.lifecycle.artifact || artifacts[state.lifecycle.artifact] === undefined)");
    expect(() => new Function(assets.js)).not.toThrow();

    const fx = await startFixture();
    try {
      const page = await fetch(`${fx.base}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Lifecycle");
    } finally {
      await fx.close();
    }
  });
});

describe("live transcript API", () => {
  function writeLifecycleRun(dir: string, id: string, extra: Record<string, unknown> = {}) {
    const runDir = join(dir, ".opencode", "lifecycle", "runs", id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "state.json"),
      JSON.stringify({
        version: 1,
        id,
        title: `Lifecycle ${id}`,
        goal: "Watch the agent work",
        target: "implemented",
        autonomy: "autopilot",
        status: "active",
        phase: "build",
        directory: dir,
        sessionID: "ses_lc",
        createdAt: "2026-12-23T10:00:00.000Z",
        updatedAt: "2026-12-23T10:05:00.000Z",
        tasks: [],
        criteria: [],
        evidence: [],
        findings: [],
        decisions: [],
        transitions: [],
        ...extra,
      }),
      "utf8",
    );
  }

  const sampleTranscript = {
    sessionID: "ses_demo",
    status: "idle" as const,
    updatedAt: 1_700_000_005_000,
    totalMessages: 2,
    truncated: false,
    messages: [
      { id: "msg_u", role: "user" as const, createdAt: 1_700_000_000_000, parts: [{ type: "text" as const, text: "Write out.txt" }] },
      {
        id: "msg_a",
        role: "assistant" as const,
        agent: "general",
        model: "opencode-go/deepseek-v4.1-flash",
        createdAt: 1_700_000_001_000,
        completedAt: 1_700_000_004_000,
        finish: "stop",
        parts: [
          { type: "reasoning" as const, text: "Planning the file write" },
          { type: "tool" as const, id: "call_1", name: "write", status: "completed", input: { path: "out.txt", content: "hi" }, output: "Created out.txt", durationMs: 120 },
          { type: "text" as const, text: "DONE" },
        ],
      },
    ],
  };

  test("GET /api/runs/:id/transcript returns agent transcripts from durable snapshots", async () => {
    const fx = await startFixture();
    try {
      fx.env.runtime.register({
        name: "demo/agent",
        description: "Agent workflow",
        async handler(ctx) {
          return ctx.agent({ prompt: "Write out.txt", agent: "general" });
        },
      });
      fx.env.host.transcript = sampleTranscript;
      fx.env.runtime.createRun({ workflow: "demo/agent", id: "run_agent_chat", input: null });
      await fx.env.runtime.drain();

      const response = await fetch(`${fx.base}/api/runs/run_agent_chat/transcript`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as any;
      expect(body.runId).toBe("run_agent_chat");
      expect(body.runStatus).toBe("completed");
      expect(body.transcripts).toHaveLength(1);
      expect(body.transcripts[0]).toMatchObject({
        sessionID: "ses_0001",
        seq: 0,
        operationSeqs: [0],
        kind: "agent",
        name: "agent",
        operationStatus: "completed",
        active: false,
      });
      expect(body.transcripts[0].transcript.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
      expect(body.transcripts[0].transcript.messages[1].parts.map((p: any) => p.type)).toEqual(["reasoning", "tool", "text"]);
      expect(body.transcripts[0].transcript.messages[1].parts[1]).toMatchObject({ name: "write", status: "completed", output: "Created out.txt" });
      // Durable snapshot persisted in SQLite.
      expect(fx.env.runtime.store.getTranscript("run_agent_chat", 0)?.sessionID).toBe("ses_0001");

      const plain = await (await fetch(`${fx.base}/api/runs/run_plain_missing/transcript`)).json() as any;
      expect(plain.error.code).toBe("run_not_found");

      fx.env.runtime.register({ name: "demo/plain", async handler(ctx) { return ctx.step("x", () => 1); } });
      fx.env.runtime.createRun({ workflow: "demo/plain", id: "run_plain_chat" });
      await fx.env.runtime.drain();
      const empty = (await (await fetch(`${fx.base}/api/runs/run_plain_chat/transcript`)).json()) as any;
      expect(empty).toEqual({ runId: "run_plain_chat", runStatus: "completed", transcripts: [] });

      const wrongMethod = await fetch(`${fx.base}/api/runs/run_agent_chat/transcript`, { method: "POST", body: "{}" });
      expect(wrongMethod.status).toBe(405);
    } finally {
      await fx.close();
    }
  });

  test("GET /api/lifecycle/runs/:id/transcript serves live session chat and degrades cleanly", async () => {
    const dir = tempProject();
    const fileBridge = createFileLifecycleBridge(dir);
    const calls: string[] = [];
    const withTranscript: LifecycleBridge = {
      ...fileBridge,
      readSessionTranscript: async (sessionID) => {
        calls.push(sessionID);
        if (sessionID === "ses_broken") {
          const { DurflowError } = await import("../src/core/errors.js");
          throw new DurflowError("context failed for ses_broken", { code: "transcript_unavailable" });
        }
        return { ...sampleTranscript, sessionID };
      },
    };
    const fx = await startFixture({ lifecycle: withTranscript, directory: dir });
    try {
      writeLifecycleRun(fx.env.directory, "lc_chat", { sessionID: "ses_lc_chat", status: "active", phase: "build" });
      const live = await fetch(`${fx.base}/api/lifecycle/runs/lc_chat/transcript`);
      expect(live.status).toBe(200);
      const body = (await live.json()) as any;
      expect(body).toMatchObject({
        lifecycleRunId: "lc_chat",
        sessionID: "ses_lc_chat",
        lifecycleStatus: "active",
        phase: "build",
      });
      expect(typeof body.updatedAt).toBe("number");
      expect(body.transcript.sessionID).toBe("ses_lc_chat");
      expect(body.transcript.messages[1].parts[2]).toEqual({ type: "text", text: "DONE" });

      writeLifecycleRun(fx.env.directory, "lc_chat_broken", { sessionID: "ses_broken", status: "active" });
      const broken = await fetch(`${fx.base}/api/lifecycle/runs/lc_chat_broken/transcript`);
      expect(broken.status).toBe(501);
      expect(((await broken.json()) as any).error.code).toBe("transcript_unavailable");

      writeLifecycleRun(fx.env.directory, "lc_chat_nosession", { sessionID: undefined });
      const noSession = await fetch(`${fx.base}/api/lifecycle/runs/lc_chat_nosession/transcript`);
      expect(noSession.status).toBe(404);
      expect(((await noSession.json()) as any).error.code).toBe("session_not_found");

      const missing = await fetch(`${fx.base}/api/lifecycle/runs/lc_missing/transcript`);
      expect(missing.status).toBe(404);
      expect(((await missing.json()) as any).error.code).toBe("lifecycle_not_found");

      const invalid = await fetch(`${fx.base}/api/lifecycle/runs/bad%20id/transcript`);
      expect(invalid.status).toBe(400);
      expect(((await invalid.json()) as any).error.code).toBe("invalid_run_id");

      // File-only bridge (no OpenCode session access) returns a clear 501.
      const fileOnly = await startFixture();
      try {
        writeLifecycleRun(fileOnly.env.directory, "lc_chat_file", { sessionID: "ses_file_only", status: "done" });
        const unavailable = await fetch(`${fileOnly.base}/api/lifecycle/runs/lc_chat_file/transcript`);
        expect(unavailable.status).toBe(501);
        const unavailableBody = (await unavailable.json()) as any;
        expect(unavailableBody.error.code).toBe("transcript_unavailable");
        expect(unavailableBody.error.message).toContain("session bridge");
      } finally {
        await fileOnly.close();
      }
      expect(calls.length).toBeGreaterThanOrEqual(1);
    } finally {
      await fx.close();
    }
  });
});
