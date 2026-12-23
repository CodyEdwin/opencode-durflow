import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import type { LifecycleBridge } from "../src/integrations/lifecycle.js";
import { normalizeTranscript } from "../src/host/transcript.js";
import { join } from "node:path";
import { runCli } from "../src/cli.js";
import { startApiServer, type ApiServerHandle } from "../src/server.js";
import { createTestRuntime, tempDir, waitFor } from "./helpers.js";

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  parsed: any;
}

async function startCliFixture(options: { withReload?: boolean; lifecycle?: LifecycleBridge } = {}) {
  const env = createTestRuntime({ pollIntervalMs: 15, leaseMs: 500 });
  env.runtime.registerMany([
    {
      name: "demo/echo",
      description: "Echoes a message",
      inputExample: { message: "hello" },
      async handler(ctx, input) {
        return ctx.step("echo", () => ({ echoed: input?.message ?? null }));
      },
    },
    {
      name: "demo/approval",
      description: "Waits for approval",
      async handler(ctx) {
        return ctx.signal("approval", { description: "Approve from CLI?" });
      },
    },
    {
      name: "demo/fail",
      description: "Always fails",
      async handler() {
        throw new Error("boom");
      },
    },
    {
      name: "demo/agent",
      description: "Runs an agent",
      async handler(ctx) {
        return ctx.agent({ prompt: "Watch the CLI agent", agent: "general" });
      },
    },
  ]);
  env.host.transcript = normalizeTranscript(
    [
      { id: "msg_u", type: "user", time: { created: 1_700_000_000_000 }, text: "Watch the CLI agent" },
      {
        id: "msg_a",
        type: "assistant",
        time: { created: 1_700_000_001_000, completed: 1_700_000_002_000 },
        agent: "general",
        model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
        finish: "stop",
        tokens: { input: 120, output: 10 },
        cost: 0.0007,
        content: [
          { type: "reasoning", text: "CLI agent thinking" },
          { type: "tool", id: "call_1", name: "write", state: { status: "completed", input: { path: "cli.txt", content: "ok" }, content: [{ type: "text", text: "Created cli.txt" }] } },
          { type: "text", text: "CLI AGENT DONE" },
        ],
      },
    ],
    "ses_cli_agent",
    { now: 1_700_000_003_000 },
  );
  let workflowStatus = { errors: [], files: ["demo.ts"], userCount: 4, builtinCount: 0 };
  const handle: ApiServerHandle = await startApiServer({
    runtime: env.runtime,
    host: "127.0.0.1",
    port: 0,
    projectDirectory: env.directory,
    projectName: "cli-test",
    version: "9.9.9",
    lifecycle: options.lifecycle,
    getWorkflowStatus: () => workflowStatus,
    reloadWorkflows: options.withReload
      ? async () => {
          env.runtime.register({ name: "demo/reloaded", description: "Reloaded workflow", handler: async () => "reloaded" });
          workflowStatus = { errors: [], files: ["demo.ts", "reloaded.ts"], userCount: 5, builtinCount: 0 };
          return workflowStatus;
        }
      : undefined,
  });
  env.runtime.start();
  const base = handle.url;

  const run = async (args: string[]): Promise<CliResult> => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runCli(["--url", base, ...args], {
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    });
    const out = stdout.join("\n");
    let parsed: any;
    try {
      parsed = JSON.parse(out);
    } catch {
      parsed = undefined;
    }
    return { code, stdout: out, stderr: stderr.join("\n"), parsed };
  };

  const detail = async (runId: string): Promise<any> => {
    const response = await fetch(`${base}/api/runs/${encodeURIComponent(runId)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as any;
  };

  return {
    env,
    handle,
    base,
    run,
    detail,
    waitForStatus: (runId: string, statuses: string[]) =>
      waitFor(async () => {
        const data = await detail(runId);
        return statuses.includes(data.run.status) ? data : undefined;
      }, { timeoutMs: 4000, intervalMs: 20 }),
    close: async () => {
      await handle.close();
      await env.runtime.close();
    },
  };
}

describe("CLI help, version and argument handling", () => {
  test("prints usage, help and version without a server", async () => {
    const io = () => {
      const out: string[] = [];
      const err: string[] = [];
      return { out, err, streams: { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) } };
    };
    let capture = io();
    expect(await runCli(["help"], capture.streams)).toBe(0);
    expect(capture.out.join("\n")).toContain("Usage: durflow <command> [options]");
    expect(capture.out.join("\n")).toContain("start <workflow>");
    expect(capture.out.join("\n")).toContain("lifecycle-start <goal>");
    expect(capture.out.join("\n")).toContain("Example");

    capture = io();
    expect(await runCli(["--help"], capture.streams)).toBe(0);
    expect(capture.out.join("\n")).toContain("signal <runId> <name>");

    capture = io();
    expect(await runCli([], capture.streams)).toBe(0);
    expect(capture.out.join("\n")).toContain("Usage:");

    capture = io();
    expect(await runCli(["version"], capture.streams)).toBe(0);
    expect(capture.out.join("\n")).toBe("durflow 0.2.0");

    capture = io();
    expect(await runCli(["--version"], capture.streams)).toBe(0);
    expect(capture.out.join("\n")).toBe("durflow 0.2.0");
  });

  test("reports bad commands, flags and arguments with exit code 2", async () => {
    const run = async (args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(args, { stdout: (t) => out.push(t), stderr: (t) => err.push(t) });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };
    expect((await run(["frobnicate"])).code).toBe(2);
    expect((await run(["frobnicate"])).err).toContain('Unknown command "frobnicate"');
    expect((await run(["--bogus", "status"])).code).toBe(2);
    expect((await run(["--bogus", "status"])).err).toContain("Unknown flag --bogus");
    expect((await run(["--url"])).code).toBe(2);
    expect((await run(["--url"])).err).toContain("requires a value");
    expect((await run(["status", "--json=yes"])).code).toBe(2);
    expect((await run(["start"])).code).toBe(2);
    expect((await run(["start"])).err).toContain("Usage: durflow start <workflow>");
    expect((await run(["get"])).code).toBe(2);
    expect((await run(["get"])).err).toContain("Usage: durflow get <runId>");
    expect((await run(["signal", "only-run"])).code).toBe(2);
    expect((await run(["cancel"])).code).toBe(2);
  });
});

describe("CLI against the plugin API", () => {
  test("health, status, ui, workflows and reload report the runtime", async () => {
    const fx = await startCliFixture({ withReload: true });
    try {
      const health = await fx.run(["health"]);
      expect(health.code).toBe(0);
      expect(health.stdout).toContain("ok · Durflow 9.9.9 · worker test-worker · project cli-test");
      const healthJson = await fx.run(["health", "--json"]);
      expect(healthJson.parsed.ok).toBe(true);
      expect(healthJson.parsed.name).toBe("opencode-durflow");

      const status = await fx.run(["status"]);
      expect(status.code).toBe(0);
      expect(status.stdout).toContain("Durflow 9.9.9 · project cli-test");
      expect(status.stdout).toContain("Worker test-worker");
      expect(status.stdout).toContain("online");
      expect(status.stdout).toContain("Workflows: 4");
      expect(status.stdout).toContain("Runs: 0 total");
      expect(status.stdout).toContain(`Dashboard: ${fx.base}`);
      const statusJson = await fx.run(["status", "--json"]);
      expect(statusJson.parsed.stats.workflows).toBe(4);
      expect(statusJson.parsed.health.projectName).toBe("cli-test");

      const ui = await fx.run(["ui"]);
      expect(ui.code).toBe(0);
      expect(ui.stdout).toBe(fx.base);
      expect((await fx.run(["ui", "--json"])).parsed.url).toBe(fx.base);

      const workflows = await fx.run(["workflows"]);
      expect(workflows.code).toBe(0);
      expect(workflows.stdout).toContain("demo/echo");
      expect(workflows.stdout).toContain("Echoes a message");
      expect(workflows.stdout).toContain('example input: {"message":"hello"}');
      const workflowsJson = await fx.run(["workflows", "--json"]);
      expect(workflowsJson.parsed.workflows.map((w: any) => w.name)).toEqual(["demo/agent", "demo/approval", "demo/echo", "demo/fail"]);

      const reload = await fx.run(["reload"]);
      expect(reload.code).toBe(0);
      expect(reload.stdout).toContain("Reloaded: 5 workflow(s) (5 user, 0 built-in).");
      expect((await fx.run(["workflows"])).stdout).toContain("demo/reloaded");
      const reloadJson = await fx.run(["reload", "--json"]);
      expect(reloadJson.parsed.workflows.map((w: any) => w.name)).toContain("demo/reloaded");
    } finally {
      await fx.close();
    }
  });

  test("start, run, list and get exercise the full CLI lifecycle", async () => {
    const fx = await startCliFixture();
    try {
      const started = await fx.run(["start", "demo/echo", "--input", '{"message":"hi"}', "--id", "run_cli_echo"]);
      expect(started.code).toBe(0);
      expect(started.stdout).toContain("Started run run_cli_echo (demo/echo).");
      expect(started.stdout).toContain("Inspect: durflow get run_cli_echo");
      expect(started.stdout).toContain(`Dashboard: ${fx.base}/#/runs/run_cli_echo`);
      const done = await fx.waitForStatus("run_cli_echo", ["completed"]);
      expect(done.run.output).toEqual({ echoed: "hi" });

      const startedJson = await fx.run(["start", "demo/echo", "--input", '{"message":"json"}', "--json"]);
      expect(startedJson.parsed.run.workflow).toBe("demo/echo");
      expect(startedJson.parsed.run.status).toBe("pending");
      await fx.waitForStatus(startedJson.parsed.run.id, ["completed"]);

      const startedNoWait = await fx.run(["start", "demo/echo", "--wait", "--no-wait", "--input", '{"message":"nw"}']);
      expect(startedNoWait.stdout).toContain("Started run");
      expect(startedNoWait.stdout).toContain("Inspect:");

      const inputFile = join(tempDir(), "input.json");
      writeFileSync(inputFile, JSON.stringify({ message: "from-file" }), "utf8");
      const ran = await fx.run(["run", "demo/echo", "--input-file", inputFile, "--id", "run_cli_run"]);
      expect(ran.code).toBe(0);
      expect(ran.stdout).toContain("run_cli_run");
      expect(ran.stdout).toContain("completed");
      expect(ran.stdout).toContain('output   {"echoed":"from-file"}');

      const ranJson = await fx.run(["run", "demo/echo", "--input", '{"message":"j"}', "--json"]);
      expect(ranJson.code).toBe(0);
      expect(ranJson.parsed.run.status).toBe("completed");
      expect(ranJson.parsed.run.output).toEqual({ echoed: "j" });

      const list = await fx.run(["list"]);
      expect(list.code).toBe(0);
      expect(list.stdout).toContain("ID");
      expect(list.stdout).toContain("run_cli_echo");
      expect(list.stdout).toContain("run_cli_run");
      expect(list.stdout).toContain("completed");

      const listJson = await fx.run(["list", "--json"]);
      expect(listJson.parsed.total).toBeGreaterThanOrEqual(4);
      const filtered = await fx.run(["list", "--workflow", "demo/echo", "--search", "from-file", "--json"]);
      expect(filtered.parsed.runs.map((r: any) => r.id)).toEqual(["run_cli_run"]);
      const completed = await fx.run(["list", "--status", "completed", "--limit", "2", "--json"]);
      expect(completed.parsed.runs).toHaveLength(2);
      expect(completed.parsed.limit).toBe(2);
      const badLimit = await fx.run(["list", "--limit", "nope"]);
      expect(badLimit.code).toBe(2);
      expect(badLimit.stderr).toContain("--limit");

      const get = await fx.run(["get", "run_cli_echo"]);
      expect(get.code).toBe(0);
      expect(get.stdout).toContain("run_cli_echo");
      expect(get.stdout).toContain("completed");
      expect(get.stdout).toContain("Input");
      expect(get.stdout).toContain('"message": "hi"');
      expect(get.stdout).toContain("Operations (1)");
      expect(get.stdout).toContain("#0 step \"echo\" completed");
      expect(get.stdout).toContain("Events (5)");
      const getJson = await fx.run(["get", "run_cli_echo", "--json"]);
      expect(getJson.parsed.run.output).toEqual({ echoed: "hi" });
      expect(getJson.parsed.operations).toHaveLength(1);
      expect((await fx.run(["show", "run_cli_echo"])).stdout).toBe(get.stdout);
    } finally {
      await fx.close();
    }
  });

  test("invalid input, missing files, failures and missing runs produce clear errors and exit codes", async () => {
    const fx = await startCliFixture();
    try {
      const badJson = await fx.run(["start", "demo/echo", "--input", "{bad"]);
      expect(badJson.code).toBe(2);
      expect(badJson.stderr).toContain("--input must be valid JSON");

      const missingFile = await fx.run(["start", "demo/echo", "--input-file", "/tmp/definitely-missing-durflow.json"]);
      expect(missingFile.code).toBe(2);
      expect(missingFile.stderr).toContain("Could not read Input file");

      const badFile = join(tempDir(), "bad.json");
      writeFileSync(badFile, "{nope", "utf8");
      const invalidFile = await fx.run(["start", "demo/echo", "--input-file", badFile]);
      expect(invalidFile.code).toBe(2);
      expect(invalidFile.stderr).toContain("is not valid JSON");

      const both = await fx.run(["start", "demo/echo", "--input", "{}", "--input-file", badFile]);
      expect(both.code).toBe(2);
      expect(both.stderr).toContain("Use either --input or --input-file");

      const unknown = await fx.run(["start", "nope/missing"]);
      expect(unknown.code).toBe(1);
      expect(unknown.stderr).toContain('Workflow "nope/missing" is not registered.');
      expect(unknown.stderr).toContain("(404)");

      const failing = await fx.run(["run", "demo/fail", "--id", "run_cli_fail"]);
      expect(failing.code).toBe(1);
      expect(failing.stdout).toContain("failed");
      expect(failing.stdout).toContain("boom");
      expect(failing.stderr).toContain("Run run_cli_fail failed: boom");

      const failingJson = await fx.run(["run", "demo/fail", "--json"]);
      expect(failingJson.code).toBe(1);
      expect(failingJson.parsed.run.status).toBe("failed");
      expect(failingJson.parsed.run.error.message).toBe("boom");

      const missingRun = await fx.run(["get", "run_missing"]);
      expect(missingRun.code).toBe(1);
      expect(missingRun.stderr).toContain('Run "run_missing" was not found.');
      expect(missingRun.stderr).toContain("(404)");

      const canceledNothing = await fx.run(["cancel", "run_missing"]);
      expect(canceledNothing.code).toBe(1);
      expect(canceledNothing.stderr).toContain("was not found");
    } finally {
      await fx.close();
    }
  });

  test("signal, approval wait, timeout and cancel against running workflows", async () => {
    const fx = await startCliFixture();
    try {
      // run --wait blocks on approval and prints a helpful hint to stderr
      const pendingRun = fx.run(["run", "demo/approval", "--id", "run_cli_wait", "--timeout", "6000"]);
      await fx.waitForStatus("run_cli_wait", ["waiting"]);
      await new Promise((resolve) => setTimeout(resolve, 450));
      const payloadFile = join(tempDir(), "payload.json");
      writeFileSync(payloadFile, JSON.stringify({ approved: true, approver: "cli" }), "utf8");
      const signal = await fx.run(["signal", "run_cli_wait", "approval", "--payload-file", payloadFile]);
      expect(signal.code).toBe(0);
      expect(signal.stdout).toContain('Delivered signal "approval"');
      expect(signal.stdout).toContain("Run status: pending");
      const waited = await pendingRun;
      expect(waited.code).toBe(0);
      expect(waited.stdout).toContain("run_cli_wait");
      expect(waited.stdout).toContain("completed");
      expect(waited.stdout).toContain('{"approved":true,"approver":"cli"}');
      expect(waited.stderr).toContain('[durflow] waiting for signal "approval"');
      expect(waited.stderr).toContain("durflow signal run_cli_wait approval");

      const signalJson = await fx.run(["signal", "run_cli_wait", "approval", "--json"]);
      expect(signalJson.code).toBe(1);
      expect(signalJson.stderr).toContain("cannot receive signals");

      const timedOut = await fx.run(["run", "demo/approval", "--id", "run_cli_timeout", "--timeout", "60"]);
      expect(timedOut.code).toBe(2);
      expect(timedOut.stderr).toContain("Timed out waiting for run run_cli_timeout");
      const detail = await fx.detail("run_cli_timeout");
      expect(detail.run.status).toBe("waiting");

      const signalMissingPayload = await fx.run(["signal", "run_cli_timeout", "approval"]);
      expect(signalMissingPayload.code).toBe(0);
      await fx.waitForStatus("run_cli_timeout", ["completed"]);

      const waiting = await fx.run(["start", "demo/approval", "--id", "run_cli_cancel"]);
      expect(waiting.code).toBe(0);
      await fx.waitForStatus("run_cli_cancel", ["waiting"]);
      const cancel = await fx.run(["cancel", "run_cli_cancel", "--reason", "no longer needed"]);
      expect(cancel.code).toBe(0);
      expect(cancel.stdout).toContain("Run run_cli_cancel cancelled.");
      const cancelledDetail = await fx.detail("run_cli_cancel");
      expect(cancelledDetail.run.status).toBe("cancelled");
      expect(cancelledDetail.run.error.message).toBe("no longer needed");
      const cancelAgain = await fx.run(["cancel", "run_cli_cancel"]);
      expect(cancelAgain.code).toBe(1);
      expect(cancelAgain.stderr).toContain("already cancelled");

      const badPayload = await fx.run(["signal", "run_cli_cancel", "approval", "--payload", "{bad"]);
      expect(badPayload.code).toBe(2);
      expect(badPayload.stderr).toContain("--payload must be valid JSON");
    } finally {
      await fx.close();
    }
  });

  test("unreachable server produces a helpful connection error", async () => {
    const stderr: string[] = [];
    const code = await runCli(["--url", "http://127.0.0.1:1", "status"], {
      stdout: () => undefined,
      stderr: (text) => stderr.push(text),
    });
    expect(code).toBe(1);
    expect(stderr.join("\n")).toContain("Cannot reach Durflow at http://127.0.0.1:1");
    expect(stderr.join("\n")).toContain("opencode-durflow");
  });
});

describe("CLI lifecycle integration", () => {
  function writeCliLifecycleRun(dir: string, id: string, extra: Record<string, unknown> = {}) {
    const runDir = join(dir, ".opencode", "lifecycle", "runs", id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, "state.json"),
      JSON.stringify({
        version: 1,
        id,
        title: `CLI lifecycle ${id}`,
        goal: "Goal from lifecycle",
        target: "implemented",
        autonomy: "autopilot",
        status: "active",
        phase: "build",
        directory: dir,
        sessionID: "ses_cli",
        createdAt: "2026-12-23T10:00:00.000Z",
        updatedAt: "2026-12-23T10:05:00.000Z",
        tasks: [
          { id: "t1", title: "Done task", status: "done" },
          { id: "t2", title: "Doing task", status: "doing" },
        ],
        criteria: [{ id: "c1", text: "Works", status: "met", evidence: "tests" }],
        evidence: [{ id: "e1", name: "test", status: "pass", command: "bun test" }],
        findings: [],
        decisions: [{ id: "d1", title: "Plan", choice: "A" }],
        transitions: [{ from: "plan", to: "build", at: "2026-12-23T10:01:00.000Z", via: "auto" }],
        ...extra,
      }),
      "utf8",
    );
    writeFileSync(join(runDir, "plan.md"), `# Plan ${id}\n`, "utf8");
  }

  test("lists and inspects lifecycle runs read-only, with JSON and error handling", async () => {
    const fx = await startCliFixture();
    try {
      const empty = await fx.run(["lifecycle"]);
      expect(empty.code).toBe(0);
      expect(empty.stdout).toContain("Lifecycle runs: 0 · integration read-only");
      expect(empty.stdout).toContain("No lifecycle runs found.");
      const emptyJson = await fx.run(["lifecycle", "--json"]);
      expect(emptyJson.parsed.runs).toEqual([]);
      expect(emptyJson.parsed.canStart).toBe(false);

      writeCliLifecycleRun(fx.env.directory, "lc_cli_1");
      writeCliLifecycleRun(fx.env.directory, "lc_cli_2", { status: "awaiting-approval", phase: "verify", updatedAt: "2026-12-23T11:00:00.000Z", pendingApproval: { gate: "release", since: "2026-12-23T10:59:00.000Z" } });
      const list = await fx.run(["lifecycle"]);
      expect(list.code).toBe(0);
      expect(list.stdout).toContain("Lifecycle runs: 2 · integration read-only");
      expect(list.stdout).toContain("- lc_cli_2");
      expect(list.stdout).toContain("awaiting-approval");
      expect(list.stdout).toContain("CLI lifecycle lc_cli_1");
      expect(list.stdout).toContain(`Dashboard: ${fx.base}/#/lifecycle`);
      const listJson = await fx.run(["lifecycle", "--json"]);
      expect(listJson.parsed.total).toBe(2);
      expect(listJson.parsed.runs.map((r: any) => r.id)).toEqual(["lc_cli_2", "lc_cli_1"]);

      const got = await fx.run(["lifecycle", "lc_cli_1"]);
      expect(got.code).toBe(0);
      expect(got.stdout).toContain("lc_cli_1 · CLI lifecycle lc_cli_1 · active · phase build");
      expect(got.stdout).toContain("Goal: Goal from lifecycle");
      expect(got.stdout).toContain("Progress: tasks 1/2 (+1 doing) · criteria 1/1 · evidence 1 (1 pass, 0 fail)");
      expect(got.stdout).toContain("Phases: Plan ✓ → Build (current) → Verify → Review");
      expect(got.stdout).toContain("Artifacts: plan.md");
      expect(got.stdout).toContain(`Dashboard: ${fx.base}/#/lifecycle/lc_cli_1`);
      const gotJson = await fx.run(["lifecycle", "lc_cli_1", "--json"]);
      expect(gotJson.parsed.run.id).toBe("lc_cli_1");
      expect(gotJson.parsed.artifacts["plan.md"]).toContain("# Plan lc_cli_1");

      const pending = await fx.run(["lifecycle", "lc_cli_2"]);
      expect(pending.stdout).toContain("Pending approval: release");

      const missing = await fx.run(["lifecycle", "lc_missing"]);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain('Lifecycle run "lc_missing" was not found.');
      expect(missing.stderr).toContain("(404)");

      const invalidId = await fx.run(["lifecycle", "bad id"]);
      expect(invalidId.code).toBe(1);
      expect(invalidId.stderr).toContain("invalid characters");
      expect(invalidId.stderr).toContain("(400)");

      const extra = await fx.run(["lifecycle", "one", "two"]);
      expect(extra.code).toBe(2);
      expect(extra.stderr).toContain("Usage: durflow lifecycle [runId]");

      const startReadOnly = await fx.run(["lifecycle-start", "Ship it"]);
      expect(startReadOnly.code).toBe(1);
      expect(startReadOnly.stderr).toContain("Starting Lifecycle runs requires the opencode-lifecycle plugin");
      expect(startReadOnly.stderr).toContain("(501)");
    } finally {
      await fx.close();
    }
  });

  test("lifecycle-start validates arguments and starts via an available bridge", async () => {
    const calls: any[] = [];
    const bridge: LifecycleBridge = {
      directory: "/tmp/project",
      artifactDir: "/tmp/project/.opencode/lifecycle",
      canStart: true,
      list: () => [],
      get: () => undefined,
      startExternal: async (input) => {
        calls.push(input);
        if (input.goal === "conflict") {
          const { DurflowError } = await import("../src/core/errors.js");
          throw new DurflowError("Session already has lifecycle run lc_x", { code: "lifecycle_conflict" });
        }
        return {
          runId: "lc_cli_new",
          sessionID: "ses_bg_cli",
          run: {
            id: "lc_cli_new",
            title: input.title ?? "Lifecycle run",
            goal: input.goal,
            status: "active",
            phase: "plan",
            target: input.target ?? "released",
            autonomy: input.autonomy ?? "autopilot",
            progress: { tasksDone: 0, tasksDoing: 0, tasksTodo: 0, tasksSkipped: 0, tasksTotal: 0, criteriaMet: 0, criteriaTotal: 0, evidenceCount: 0, evidencePassed: 0, evidenceFailed: 0, findingsOpen: 0, findingsTotal: 0, decisions: 0, transitions: 0, debugRounds: 0 },
            phases: [{ id: "plan", label: "Plan", state: "current" }],
            debug: undefined,
          },
          message: "Started lifecycle run lc_cli_new",
          existing: false,
        };
      },
    };
    const fx = await startCliFixture({ lifecycle: bridge });
    try {
      const started = await fx.run(["lifecycle-start", "Ship the CLI", "extra words", "--target", "implemented", "--autonomy", "guided", "--title", "CLI Run"]);
      expect(started.code).toBe(0);
      expect(started.stdout).toContain("Started lifecycle run lc_cli_new (guided, target implemented).");
      expect(started.stdout).toContain("Session: ses_bg_cli");
      expect(started.stdout).toContain("Started lifecycle run lc_cli_new");
      expect(started.stdout).toContain(`Dashboard: ${fx.base}/#/lifecycle/lc_cli_new`);
      expect(calls[0]).toEqual({ goal: "Ship the CLI extra words", target: "implemented", autonomy: "guided", title: "CLI Run" });

      const guided = await fx.run(["lifecycle-start", "Guided flag", "--guided", "--json"]);
      expect(guided.code).toBe(0);
      expect(guided.parsed.runId).toBe("lc_cli_new");
      expect(calls[1]).toEqual({ goal: "Guided flag", target: "released", autonomy: "guided", title: undefined });

      const plain = await fx.run(["lifecycle-start", "Plain goal"]);
      expect(plain.code).toBe(0);
      expect(plain.stdout).toContain("(autopilot, target released)");

      const noGoal = await fx.run(["lifecycle-start"]);
      expect(noGoal.code).toBe(2);
      expect(noGoal.stderr).toContain("Usage: durflow lifecycle-start <goal>");

      const badTarget = await fx.run(["lifecycle-start", "Bad target", "--target", "nope"]);
      expect(badTarget.code).toBe(1);
      expect(badTarget.stderr).toContain("Invalid lifecycle target");
      expect(badTarget.stderr).toContain("(400)");

      const badAutonomy = await fx.run(["lifecycle-start", "Bad autonomy", "--autonomy", "auto"]);
      expect(badAutonomy.code).toBe(1);
      expect(badAutonomy.stderr).toContain("Invalid lifecycle autonomy");

      const before = calls.length;
      const conflict = await fx.run(["lifecycle-start", "conflict"]);
      expect(conflict.code).toBe(1);
      expect(conflict.stderr).toContain("Session already has lifecycle run");
      expect(conflict.stderr).toContain("(409)");
      expect(calls.length).toBe(before + 1);
    } finally {
      await fx.close();
    }
  });
});

describe("CLI transcript commands", () => {
  test("transcript prints a readable chat log, supports JSON/limit/session and errors", async () => {
    const fx = await startCliFixture();
    try {
      const ran = await fx.run(["run", "demo/agent", "--input", '{"prompt":"Watch the CLI agent"}', "--id", "run_cli_agent"]);
      expect(ran.code).toBe(0);
      expect(ran.stdout).toContain("completed");
      const tx = await fx.run(["transcript", "run_cli_agent"]);
      expect(tx.code).toBe(0);
      expect(tx.stdout).toContain("run_cli_agent · agent agent · session ses_0001 · completed");
      expect(tx.stdout).toContain("Agent chat: idle · 2 of 2 message(s)");
      expect(tx.stdout).toContain(`Dashboard: ${fx.base}/#/runs/run_cli_agent`);
      expect(tx.stdout).toContain("[user");
      expect(tx.stdout).toContain("Watch the CLI agent");
      expect(tx.stdout).toContain("[assistant");
      expect(tx.stdout).toContain("[thinking] CLI agent thinking");
      expect(tx.stdout).toContain("[tool write · completed");
      expect(tx.stdout).toContain("> Created cli.txt");
      expect(tx.stdout).toContain("CLI AGENT DONE");
      expect(tx.stdout).toContain("tokens in=120 out=10");
      expect(tx.stdout).toContain("cost=0.0007");

      const json = await fx.run(["transcript", "run_cli_agent", "--json"]);
      expect(json.code).toBe(0);
      expect(json.parsed.transcripts[0]).toMatchObject({ sessionID: "ses_0001", kind: "agent", operationStatus: "completed", active: false });
      expect(json.parsed.transcripts[0].transcript.messages[1].parts.map((p: any) => p.type)).toEqual(["reasoning", "tool", "text"]);

      const limited = await fx.run(["transcript", "run_cli_agent", "--limit", "1"]);
      expect(limited.code).toBe(0);
      expect(limited.stdout).toContain("CLI AGENT DONE");
      expect(limited.stdout).not.toContain("[user");
      expect(limited.stdout).toContain("earlier transcript truncated");

      const allMessages = await fx.run(["transcript", "run_cli_agent", "--limit", "0"]);
      expect(allMessages.code).toBe(0);
      expect(allMessages.stdout).toContain("Watch the CLI agent");

      const bySession = await fx.run(["transcript", "run_cli_agent", "--session", "ses_0001"]);
      expect(bySession.code).toBe(0);
      expect(bySession.stdout).toContain("session ses_0001");
      const badSession = await fx.run(["transcript", "run_cli_agent", "--session", "ses_nope"]);
      expect(badSession.code).toBe(1);
      expect(badSession.stderr).toContain('No transcript for session "ses_nope"');
      expect(badSession.stderr).toContain("ses_0001");

      const badLimit = await fx.run(["transcript", "run_cli_agent", "--limit", "nope"]);
      expect(badLimit.code).toBe(2);
      expect(badLimit.stderr).toContain("--limit must be a non-negative integer");
      const noId = await fx.run(["transcript"]);
      expect(noId.code).toBe(2);
      expect(noId.stderr).toContain("Usage: durflow transcript <runId>");
      const missing = await fx.run(["transcript", "run_missing"]);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain('Run "run_missing" was not found.');
      expect(missing.stderr).toContain("(404)");

      await fx.run(["start", "demo/echo", "--id", "run_cli_plain"]);
      await fx.waitForStatus("run_cli_plain", ["completed"]);
      const plain = await fx.run(["transcript", "run_cli_plain"]);
      expect(plain.code).toBe(0);
      expect(plain.stdout).toContain("No agent transcript recorded for run run_cli_plain yet.");
    } finally {
      await fx.close();
    }
  });

  test("lifecycle-transcript prints Lifecycle session chat and reports unavailable bridges", async () => {
    const runDetail = {
      run: { id: "lc_cli_chat", goal: "Watch lifecycle", sessionID: "ses_lc_chat", status: "active", phase: "build" },
      summary: { id: "lc_cli_chat", status: "active", phase: "build", sessionID: "ses_lc_chat", progress: { tasksDone: 0, tasksTotal: 0, criteriaMet: 0, criteriaTotal: 0, evidenceCount: 0, evidencePassed: 0, evidenceFailed: 0, findingsOpen: 0, findingsTotal: 0, decisions: 0, transitions: 0, debugRounds: 0 }, phases: [] },
      artifacts: {},
    };
    const transcript = normalizeTranscript(
      [
        { type: "user", id: "u", text: "Watch lifecycle", time: { created: 1000 } },
        {
          type: "assistant",
          id: "a",
          agent: "lifecycle-autopilot",
          time: { created: 1001, completed: 2000 },
          finish: "stop",
          content: [{ type: "text", text: "LIFECYCLE CHAT LOG" }],
        },
      ],
      "ses_lc_chat",
    );
    const bridge: LifecycleBridge = {
      directory: "/tmp/p",
      artifactDir: "/tmp/p/.opencode/lifecycle",
      canStart: true,
      list: () => [runDetail.summary as any],
      get: (id) => (id === "lc_cli_chat" ? (runDetail as any) : undefined),
      readSessionTranscript: async () => transcript,
      startExternal: async () => { throw new Error("not used"); },
    };
    const fx = await startCliFixture({ lifecycle: bridge });
    try {
      const tx = await fx.run(["lifecycle-transcript", "lc_cli_chat"]);
      expect(tx.code).toBe(0);
      expect(tx.stdout).toContain("Lifecycle run lc_cli_chat · session ses_lc_chat · active · phase build");
      expect(tx.stdout).toContain("Agent chat: idle · 2 of 2 message(s)");
      expect(tx.stdout).toContain("LIFECYCLE CHAT LOG");
      expect(tx.stdout).toContain(`Dashboard: ${fx.base}/#/lifecycle/lc_cli_chat`);
      const json = await fx.run(["lifecycle-transcript", "lc_cli_chat", "--json"]);
      expect(json.code).toBe(0);
      expect(json.parsed.transcript.messages[1].parts[0]).toEqual({ type: "text", text: "LIFECYCLE CHAT LOG" });
      const noId = await fx.run(["lifecycle-transcript"]);
      expect(noId.code).toBe(2);
      expect(noId.stderr).toContain("Usage: durflow lifecycle-transcript <runId>");
      const missing = await fx.run(["lifecycle-transcript", "lc_missing"]);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain('Lifecycle run "lc_missing" was not found.');
      expect(missing.stderr).toContain("(404)");
    } finally {
      await fx.close();
    }

    const noTranscriptBridge: LifecycleBridge = { ...bridge, readSessionTranscript: undefined };
    const unavailable = await startCliFixture({ lifecycle: noTranscriptBridge });
    try {
      const result = await unavailable.run(["lifecycle-transcript", "lc_cli_chat"]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Live Lifecycle transcripts require the OpenCode session bridge");
      expect(result.stderr).toContain("(501)");
    } finally {
      await unavailable.close();
    }
  });
});

describe("bin/durflow launcher", () => {
  test("resolves symlinks from node_modules/.bin and prints the version", () => {
    const root = tempDir();
    const binDir = join(root, "node_modules", ".bin");
    mkdirSync(binDir, { recursive: true });
    const link = join(binDir, "durflow");
    const target = join(import.meta.dir, "..", "bin", "durflow");
    symlinkSync(target, link);
    const result = Bun.spawnSync(["sh", link, "--version"], { stdout: "pipe", stderr: "pipe" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe("durflow 0.2.0");
    expect(result.stderr.toString()).not.toContain("Module not found");
  });
});
