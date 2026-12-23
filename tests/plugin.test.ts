import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import plugin, { PLUGIN_ID, PLUGIN_VERSION } from "../src/plugin.js";
import { makeFakeOpenCode } from "./fake-opencode.js";
import { waitFor } from "./helpers.js";

const CUSTOM_ECHO = `export default {
  name: "custom/echo",
  description: "Custom echo workflow",
  inputExample: { message: "hi" },
  async handler(ctx, input) {
    const result = await ctx.step("echo", () => ({ message: input && input.message ? input.message : "default" }));
    ctx.log("custom echo log");
    return result;
  },
};`;

const CUSTOM_SLOW = `export default {
  name: "custom/slow",
  description: "Sleeps briefly",
  inputExample: {},
  async handler(ctx) {
    const before = await ctx.step("before", () => "started");
    const wakeAt = await ctx.sleep(80);
    return { before, wakeAt };
  },
};`;

async function setupPlugin(options: {
  directory?: string;
  options?: Record<string, unknown>;
  files?: Record<string, string>;
  config?: Record<string, unknown>;
  rpcStart?: (input: any, callIndex: number) => any;
  disableRpc?: boolean;
} = {}) {
  const fake = makeFakeOpenCode({ directory: options.directory, options: options.options, rpcStart: options.rpcStart });
  if (options.disableRpc) (fake.ctx as any).rpc = undefined;
  const workflowsDir = join(fake.directory, ".opencode", "durflow", "workflows");
  mkdirSync(workflowsDir, { recursive: true });
  if (options.config) {
    writeFileSync(join(fake.directory, ".opencode", "durflow.json"), JSON.stringify(options.config, null, 2));
  }
  for (const [rel, content] of Object.entries(options.files ?? {})) {
    const full = join(fake.directory, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  const cleanup = (await plugin.setup(fake.ctx)) ?? (() => undefined);
  const tool = fake.tools.get("durflow");
  const command = fake.commands.get("durflow");
  const runTool = async (args: Record<string, unknown>): Promise<string> => {
    const result = await tool.execute(args, { sessionID: "ses_user" });
    return result.content as string;
  };
  const getDetail = async (base: string, runId: string) => {
    const response = await fetch(`${base}/api/runs/${encodeURIComponent(runId)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as any;
  };
  const waitForRun = async (base: string, runId: string, statuses = ["completed", "failed", "cancelled"]) => {
    return waitFor(
      async () => {
        const detail = await getDetail(base, runId);
        return statuses.includes(detail.run.status) ? detail : undefined;
      },
      { timeoutMs: 5000, intervalMs: 20, message: `run ${runId} did not reach ${statuses.join("/")}` },
    );
  };
  return { fake, cleanup, tool, command, runTool, getDetail, waitForRun };
}

function extractRunId(text: string): string {
  const match = text.match(/(?:Started run|started|run)\s+([A-Za-z0-9][A-Za-z0-9_.:-]*)/);
  if (!match) throw new Error(`Could not find run id in: ${text}`);
  return match[1];
}

async function runCommand(
  fake: ReturnType<typeof makeFakeOpenCode>,
  command: any,
  text: string,
  sessionID = "ses_user",
): Promise<string> {
  const before = fake.sessionPrompts.length;
  await command.execute({ sessionID, prompt: { text }, delivery: "steer" });
  await waitFor(() => fake.sessionPrompts.length > before, { timeoutMs: 2000 });
  return fake.sessionPrompts[fake.sessionPrompts.length - 1].text;
}

describe("plugin registration and dashboard lifecycle", () => {
  test("registers the durflow tool and command, starts worker + dashboard, and cleans up", async () => {
    const { fake, cleanup, tool, command, runTool } = await setupPlugin({
      files: { ".opencode/durflow/workflows/custom-echo.ts": CUSTOM_ECHO },
      options: { port: 0, pollIntervalMs: 15, leaseMs: 500 },
    });
    try {
      expect(PLUGIN_ID).toBe("opencode-durflow");
      expect(PLUGIN_VERSION).toBe("0.2.0");
      expect(tool).toBeDefined();
      expect(tool.name).toBe("durflow");
      expect(tool.description).toContain("durable workflow execution");
      expect(tool.description).toContain("start: start a run");
      expect(Array.from(fake.commands.keys())).toEqual(["durflow"]);
      expect(command.description).toContain("Durflow durable workflows");

      const status = await runTool({ action: "status" });
      expect(status).toContain(`Durflow ${PLUGIN_VERSION} — worker running`);
      expect(status).toMatch(/Dashboard: http:\/\/127\.0\.0\.1:\d+/);
      expect(status).toContain(`Project: ${fake.directory}`);
      expect(status).toContain(join(fake.directory, ".opencode", "durflow", "durflow.db"));
      expect(status).toContain("Workflows: 8 registered (7 built-in, 1 user)");
      expect(status).toContain("Lifecycle: 0 run(s) · start via RPC available");
      expect(status).toContain("Worker: ");
      expect(status).toContain("concurrency 4");
      expect(status).toContain("lease 500ms");
      expect(status).toContain("poll 15ms");
      expect(status).toContain("Runs: 0 total");

      const base = (await runTool({ action: "ui" })).trim();
      expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const html = await fetch(base);
      expect(html.status).toBe(200);
      expect(await html.text()).toContain("Durflow");
      const health = (await (await fetch(`${base}/api/health`)).json()) as any;
      expect(health.ok).toBe(true);
      expect(health.version).toBe(PLUGIN_VERSION);
      expect(health.projectName).toBe(basename(fake.directory));
      expect(existsSync(join(fake.directory, ".opencode", "durflow", "durflow.db"))).toBe(true);

      const workflows = await runTool({ action: "workflows" });
      expect(workflows).toContain("custom/echo: Custom echo workflow");
      expect(workflows).toContain("durflow/approval [built-in]");
      expect(await runTool({ action: "help" })).toContain("Actions:");

      await cleanup();
      expect(fake.disposals).toContain("tool");
      expect(fake.disposals).toContain("command");
      expect(fake.tools.size).toBe(0);
      expect(fake.commands.size).toBe(0);
      await expect(fetch(`${base}/api/health`)).rejects.toThrow();
      // Cleanup is idempotent.
      await cleanup();
    } finally {
      await cleanup();
    }
  });

  test("config file is loaded and the UI can be disabled", async () => {
    const { fake, cleanup, runTool } = await setupPlugin({
      options: { port: 0 },
      config: {
        port: 0,
        pollIntervalMs: 30,
        leaseMs: 700,
        maxConcurrentRuns: 2,
        builtinWorkflows: false,
        ui: true,
        workflowsDir: "my-workflows",
      },
      files: {
        "my-workflows/cfg.ts": `export default { name: "cfg/flow", description: "From custom dir", handler: () => "ok" };`,
      },
    });
    try {
      const status = await runTool({ action: "status" });
      expect(status).toContain("Workflows: 1 registered (0 built-in, 1 user)");
      expect(status).toContain("concurrency 2");
      expect(status).toContain("lease 700ms");
      expect(status).toContain("poll 30ms");
      expect(status).toMatch(/Dashboard: http:\/\/127\.0\.0\.1:\d+/);
      const workflows = await runTool({ action: "workflows" });
      expect(workflows).toContain("cfg/flow: From custom dir");
      expect(workflows).not.toContain("durflow/echo");
      expect(fake.directory).toContain("opencode-durflow");
    } finally {
      await cleanup();
    }

    const disabled = await setupPlugin({ options: { ui: false, port: 0, pollIntervalMs: 15 } });
    try {
      const status = await disabled.runTool({ action: "status" });
      expect(status).toContain("Dashboard: disabled");
      expect(await disabled.runTool({ action: "ui" })).toContain("Dashboard is disabled");
      expect(await disabled.runTool({ action: "start", workflow: "durflow/echo", input: { message: "no ui" } })).toContain(
        "Started run",
      );
      const list = await disabled.runTool({ action: "list" });
      expect(list).toContain("durflow/echo");
      expect(existsSync(join(disabled.fake.directory, ".opencode", "durflow", "durflow.db"))).toBe(true);
    } finally {
      await disabled.cleanup();
    }
  });
});

describe("tool actions and background execution", () => {
  test("start, list, get, reload and background timer runs work through the tool", async () => {
    const { fake, cleanup, runTool, waitForRun } = await setupPlugin({
      options: { port: 0, pollIntervalMs: 15, leaseMs: 500 },
      files: {
        ".opencode/durflow/workflows/custom-echo.ts": CUSTOM_ECHO,
        ".opencode/durflow/workflows/custom-slow.ts": CUSTOM_SLOW,
      },
    });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      const started = await runTool({
        action: "start",
        workflow: "custom/echo",
        input: { message: "hello" },
        id: "run_tool_echo",
      });
      expect(started).toContain("Started run run_tool_echo (custom/echo");
      expect(started).toContain(`Dashboard: ${base}/#/runs/run_tool_echo`);
      const echo = await waitForRun(base, "run_tool_echo");
      expect(echo.run.status).toBe("completed");
      expect(echo.run.output).toEqual({ message: "hello" });
      expect(echo.operations).toHaveLength(1);
      expect(echo.events.some((event: any) => event.type === "log")).toBe(true);

      const slowStarted = await runTool({ action: "start", workflow: "custom/slow", id: "run_tool_slow" });
      expect(slowStarted).toContain("Started run run_tool_slow");
      const waiting = await waitForRun(base, "run_tool_slow", ["waiting"]);
      expect(waiting.run.waitingFor).toMatchObject({ kind: "timer" });
      const slow = await waitForRun(base, "run_tool_slow");
      expect(slow.run.status).toBe("completed");
      expect(slow.run.output.before).toBe("started");
      expect(echo.workflowDescription).toBe("Custom echo workflow");

      const listAll = await runTool({ action: "list" });
      expect(listAll).toContain("run_tool_echo");
      expect(listAll).toContain("run_tool_slow");
      const listCompleted = await runTool({ action: "list", status: "completed" });
      expect(listCompleted).toContain("run_tool_echo");
      const listRunning = await runTool({ action: "list", status: "running" });
      expect(listRunning).toBe("No runs match.");
      const listWorkflow = await runTool({ action: "list", workflow: "custom/echo" });
      expect(listWorkflow).toContain("run_tool_echo");
      expect(listWorkflow).not.toContain("run_tool_slow");
      const listLimit = await runTool({ action: "list", limit: 1 });
      expect(listLimit).toContain("Runs (1 of 2)");

      const got = await runTool({ action: "get", runId: "run_tool_echo" });
      expect(got).toContain("Run run_tool_echo · custom/echo · completed");
      expect(got).toContain('Output: {"message":"hello"}');
      expect(got).toContain(`Dashboard: ${base}/#/runs/run_tool_echo`);
      expect(got).toContain('Operations (1):');
      expect(await runTool({ action: "get", runId: "missing" })).toContain("Error: Run \"missing\" was not found.");
      expect(await runTool({ action: "get" })).toContain("Error: action=get requires `runId`");

      expect(await runTool({ action: "start" })).toContain("Error: action=start requires `workflow`");
      expect(await runTool({ action: "start", workflow: "no/such" })).toContain("Error: Workflow \"no/such\" is not registered.");
      expect(await runTool({ action: "start", workflow: "custom/echo", id: "run_tool_echo" })).toContain("already exists");
      expect(await runTool({ action: "fly" })).toContain('Error: unknown action "fly"');
      expect(await runTool({ action: "list", status: "bogus" })).toContain("Unknown status");

      // Reload picks up new files and surfaces load errors.
      writeFileSync(
        join(fake.directory, ".opencode", "durflow", "workflows", "added.js"),
        `export default { name: "custom/added", description: "Added later", handler: () => "added" };`,
      );
      const reloaded = await runTool({ action: "reload" });
      expect(reloaded).toContain("10 registered (3 user, 7 built-in)");
      expect(await runTool({ action: "workflows" })).toContain("custom/added: Added later");

      writeFileSync(
        join(fake.directory, ".opencode", "durflow", "workflows", "broken.js"),
        `export default { name: "broken/one", handler: () => {`,
      );
      const withError = await runTool({ action: "reload" });
      expect(withError).toContain("1 load error(s)");
      expect(withError).toContain("broken.js");
      const statusWithError = await runTool({ action: "status" });
      expect(statusWithError).toContain("1 load error(s)");
      expect(statusWithError).toContain("Workflow load errors:");
      const workflowsWithError = await runTool({ action: "workflows" });
      expect(workflowsWithError).toContain("Load errors:");
      expect(workflowsWithError).toContain("broken.js");
      // Good workflows still run while a bad file is present.
      await runTool({ action: "start", workflow: "custom/added", id: "run_added" });
      const added = await waitForRun(base, "run_added");
      expect(added.run.output).toBe("added");

      unlinkSync(join(fake.directory, ".opencode", "durflow", "workflows", "broken.js"));
      const fixed = await runTool({ action: "reload" });
      expect(fixed).not.toContain("load error");
      expect(fixed).toContain("10 registered");
    } finally {
      await cleanup();
    }
  });

  test("approval, signal and cancel actions work through the tool", async () => {
    const { cleanup, runTool, waitForRun } = await setupPlugin({
      options: { port: 0, pollIntervalMs: 15, leaseMs: 500 },
    });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      await runTool({ action: "start", workflow: "durflow/approval", input: { request: "Ship v1" }, id: "run_ap" });
      const waiting = await waitForRun(base, "run_ap", ["waiting"]);
      expect(waiting.run.waitingFor).toEqual({ kind: "signal", name: "approval", description: "Ship v1" });
      const waitingView = await runTool({ action: "get", runId: "run_ap" });
      expect(waitingView).toContain("waiting for signal approval");
      expect(waitingView).toContain("Operations (1):");
      expect(waitingView).toContain('#0 signal "approval" running attempts=0');
      expect(waitingView).toContain("signal.waiting");

      expect(await runTool({ action: "signal", runId: "run_ap", name: "approval" })).toContain("Delivered signal");
      const finished = await waitForRun(base, "run_ap");
      expect(finished.run.status).toBe("completed");
      expect(finished.run.output).toEqual({ approved: false, request: "Ship v1", approver: null, note: null });

      await runTool({ action: "start", workflow: "durflow/approval", input: { request: "Ship v2" }, id: "run_ap2" });
      await waitForRun(base, "run_ap2", ["waiting"]);
      const sent = await runTool({
        action: "signal",
        runId: "run_ap2",
        name: "approval",
        payload: { approved: true, approver: "tester", note: "go" },
      });
      expect(sent).toContain("Delivered signal \"approval\"");
      const approved = await waitForRun(base, "run_ap2");
      expect(approved.run.output).toEqual({ approved: true, request: "Ship v2", approver: "tester", note: "go" });
      expect(await runTool({ action: "signal", runId: "run_ap2", name: "approval" })).toContain("cannot receive signals");
      expect(await runTool({ action: "signal", runId: "run_ap2" })).toContain("Error: action=signal requires `name`");
      expect(await runTool({ action: "signal" })).toContain("Error: action=signal requires `runId`");

      await runTool({ action: "start", workflow: "durflow/approval", id: "run_cancel_tool" });
      await waitForRun(base, "run_cancel_tool", ["waiting"]);
      expect(await runTool({ action: "cancel", runId: "run_cancel_tool", reason: "changed mind" })).toContain("cancelled");
      const cancelled = await runTool({ action: "get", runId: "run_cancel_tool" });
      expect(cancelled).toContain("cancelled");
      expect(cancelled).toContain("changed mind");
      expect(await runTool({ action: "cancel", runId: "run_cancel_tool" })).toContain("already cancelled");
      expect(await runTool({ action: "cancel" })).toContain("Error: action=cancel requires `runId`");
    } finally {
      await cleanup();
    }
  });

  test("generate and agent workflows run through the OpenCode host (OpenCode Go model, child session)", async () => {
    const { fake, cleanup, runTool, waitForRun } = await setupPlugin({
      options: { port: 0, pollIntervalMs: 15, leaseMs: 500 },
    });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      await runTool({ action: "start", workflow: "durflow/generate", input: { prompt: "Say hi" }, id: "run_gen" });
      const generated = await waitForRun(base, "run_gen");
      expect(generated.run.status).toBe("completed");
      expect(generated.run.output).toEqual({
        text: "Generated: Say hi",
        model: "opencode-go/deepseek-v4.1-flash",
      });
      expect(fake.generateCalls).toEqual([
        { prompt: "Say hi", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } },
      ]);

      await runTool({ action: "start", workflow: "durflow/agent", input: { prompt: "Do work", agent: "build" }, id: "run_agent" });
      const agent = await waitForRun(base, "run_agent");
      expect(agent.run.status).toBe("completed");
      expect(agent.run.output).toEqual({
        text: "Fake agent reply: Do work",
        sessionID: "ses_fake_001",
        agent: "build",
        model: "opencode-go/deepseek-v4.1-flash",
        usage: { inputTokens: 50, outputTokens: 12, reasoningTokens: 2, cost: 0.0005 },
      });
      expect(fake.createSessionCalls[0]).toEqual({
        title: "Durflow run_agent step 0",
        location: { directory: fake.directory },
        agent: "build",
        model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
        metadata: { durflow: true, durflowRunId: "run_agent", durflowWorkflow: "durflow/agent", durflowStepSeq: 0 },
      });
      expect(fake.promptCalls).toHaveLength(1);
      expect(fake.promptCalls[0]).toMatchObject({
        sessionID: "ses_fake_001",
        text: "Do work",
        delivery: "steer",
      });
      expect(fake.promptCalls[0].id).toMatch(/^msg_[0-9a-f]{26}$/);
      expect(fake.waitCalls).toEqual([{ sessionID: "ses_fake_001" }]);
      expect(fake.contextCalls.length).toBeGreaterThanOrEqual(1);
      expect(fake.contextCalls.every((call: any) => call.sessionID === "ses_fake_001")).toBe(true);
      expect(agent.operations.map((op: any) => [op.kind, op.name, op.status])).toEqual([["agent", "agent", "completed"]]);

      await runTool({
        action: "start",
        workflow: "durflow/approval-agent",
        input: { request: "Write announcement", prompt: "Write it" },
        id: "run_aa",
      });
      const waiting = await waitForRun(base, "run_aa", ["waiting"]);
      expect(waiting.run.status).toBe("waiting");
      expect(fake.createSessionCalls).toHaveLength(1);
      await runTool({ action: "signal", runId: "run_aa", name: "approval", payload: { approved: true, approver: "tester" } });
      const approved = await waitForRun(base, "run_aa");
      expect(approved.run.status).toBe("completed");
      expect(approved.run.output).toEqual({
        approved: true,
        approver: "tester",
        text: "Fake agent reply: Write it",
        sessionID: "ses_fake_002",
        model: "opencode-go/deepseek-v4.1-flash",
      });
      expect(fake.createSessionCalls).toHaveLength(2);
      expect(fake.createSessionCalls[1].title).toBe("Durflow approval-agent run_aa");
    } finally {
      await cleanup();
    }
  });
});

describe("/durflow command", () => {
  test("dispatches subcommands and relays results through session.prompt", async () => {
    const { fake, cleanup, command, waitForRun, runTool } = await setupPlugin({
      options: { port: 0, pollIntervalMs: 15, leaseMs: 500 },
      files: {
        ".opencode/durflow/workflows/custom-echo.ts": CUSTOM_ECHO,
        ".opencode/durflow/workflows/custom-slow.ts": CUSTOM_SLOW,
      },
    });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      expect(await runCommand(fake, command, "")).toContain("[opencode-durflow]");
      expect(fake.sessionPrompts.at(-1)?.text).toContain("Durflow 0.2.0 — worker running");
      expect(await runCommand(fake, command, "status")).toContain("Workflows: 9 registered");
      expect(await runCommand(fake, command, "help")).toContain("/durflow start <workflow> [json]");
      expect(await runCommand(fake, command, "?")).toContain("/durflow signal");
      expect(await runCommand(fake, command, "ui")).toContain(base);
      expect(await runCommand(fake, command, "workflows")).toContain("custom/echo: Custom echo workflow");

      const startedNotice = await runCommand(fake, command, 'start custom/echo {"message":"from command"}');
      const runId = extractRunId(startedNotice);
      expect(startedNotice).toContain(`Started run ${runId}`);
      const completed = await waitForRun(base, runId);
      expect(completed.run.output).toEqual({ message: "from command" });

      expect(await runCommand(fake, command, "list")).toContain(runId);
      expect(await runCommand(fake, command, "list completed")).toContain(runId);
      expect(await runCommand(fake, command, `get ${runId}`)).toContain("completed");
      expect(await runCommand(fake, command, `show ${runId}`)).toContain("completed");

      const apNotice = await runCommand(fake, command, "start durflow/approval");
      const apId = extractRunId(apNotice);
      await waitForRun(base, apId, ["waiting"]);
      expect(await runCommand(fake, command, `signal ${apId} approval {"approved":true}`)).toContain("Delivered signal");
      const apDone = await waitForRun(base, apId);
      expect(apDone.run.output.approved).toBe(true);
      expect(await runCommand(fake, command, `get ${apId}`)).toContain("approval");

      const cancelNotice = await runCommand(fake, command, "start durflow/approval");
      const cancelId = extractRunId(cancelNotice);
      await waitForRun(base, cancelId, ["waiting"]);
      expect(await runCommand(fake, command, `cancel ${cancelId} not needed`)).toContain("cancelled");

      writeFileSync(
        join(fake.directory, ".opencode", "durflow", "workflows", "extra.js"),
        `export default { name: "custom/extra", description: "Extra", handler: () => 1 };`,
      );
      expect(await runCommand(fake, command, "reload")).toContain("10 registered");
      expect(await runCommand(fake, command, "workflows")).toContain("custom/extra");

      expect(await runCommand(fake, command, "nope")).toContain('Unknown /durflow subcommand "nope"');
      expect(await runCommand(fake, command, "start")).toContain("Usage: /durflow start <workflow> [json-input]");
      expect(await runCommand(fake, command, "start custom/echo {bad json")).toContain("must be valid JSON");
      expect(await runCommand(fake, command, "get")).toContain("Usage: /durflow get <runId>");
      expect(await runCommand(fake, command, "signal nope")).toContain("Usage: /durflow signal <runId> <name>");
      expect(await runCommand(fake, command, "cancel")).toContain("Usage: /durflow cancel <runId>");
      expect(await runCommand(fake, command, "signal missing approval")).toContain("Error: Run \"missing\" was not found.");
    } finally {
      await cleanup();
    }
  });
});

describe("resilience", () => {
  test("broken workflow files are surfaced without preventing startup or healthy workflows", async () => {
    const { fake, cleanup, runTool, waitForRun } = await setupPlugin({
      options: { port: 0, pollIntervalMs: 15, leaseMs: 500 },
      files: {
        ".opencode/durflow/workflows/broken.ts": `export default { name: "bad/flow", handler: () => {`,
        ".opencode/durflow/workflows/good.ts": `export default { name: "good/flow", description: "Healthy", handler: () => "healthy" };`,
      },
    });
    try {
      const status = await runTool({ action: "status" });
      expect(status).toContain("1 load error(s)");
      expect(status).toContain("broken.ts");
      const workflows = await runTool({ action: "workflows" });
      expect(workflows).toContain("good/flow: Healthy");
      expect(workflows).toContain("Load errors:");
      const base = (await runTool({ action: "ui" })).trim();
      const started = await runTool({ action: "start", workflow: "good/flow", id: "run_good" });
      expect(started).toContain("Started run run_good");
      expect((await waitForRun(base, "run_good")).run.output).toBe("healthy");

      writeFileSync(
        join(fake.directory, ".opencode", "durflow", "workflows", "broken.ts"),
        `export default { name: "bad/flow", description: "Fixed", handler: () => "fixed" };`,
      );
      const reloaded = await runTool({ action: "reload" });
      expect(reloaded).toContain("9 registered");
      expect(reloaded).not.toContain("load error");
      expect(reloaded.split("\n")[0]).toContain("9 registered (2 user, 7 built-in)");
    } finally {
      await cleanup();
    }
  });
});

describe("lifecycle integration through the plugin", () => {
  test("tool action lifecycle lists, inspects and starts Lifecycle runs through RPC", async () => {
    const { fake, cleanup, runTool } = await setupPlugin({ options: { port: 0, pollIntervalMs: 15, leaseMs: 500 } });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      expect(await runTool({ action: "lifecycle" })).toContain("No lifecycle runs found. Lifecycle integration: ready (RPC start available)");
      expect(await runTool({ action: "help" })).toContain("lifecycle: list opencode-lifecycle runs");

      const started = await runTool({ action: "lifecycle", goal: "Add docs", target: "implemented", autonomy: "autopilot", title: "Tool Run" });
      expect(started).toContain("Started lifecycle run lc_fake_1 (autopilot, target implemented).");
      expect(started).toContain("Session: ses_fake_001");
      expect(started).toContain(`Dashboard: ${base}/#/lifecycle/lc_fake_1`);
      expect(fake.createSessionCalls.at(-1)).toMatchObject({
        title: "Lifecycle: Tool Run",
        agent: "lifecycle-autopilot",
        location: { directory: fake.directory },
        metadata: { durflow: true, integration: "opencode-lifecycle" },
      });
      expect(fake.rpcCalls.at(-1)).toEqual({
        definitionId: "opencode-lifecycle",
        method: "start",
        input: { sessionID: "ses_fake_001", goal: "Add docs", target: "implemented", autonomy: "autopilot", title: "Tool Run" },
      });

      const list = await runTool({ action: "lifecycle" });
      expect(list).toContain("Lifecycle runs (1) · integration RPC start available:");
      expect(list).toContain("lc_fake_1 · Tool Run · active · phase plan · tasks 0/1 · criteria 0/1");
      const got = await runTool({ action: "lifecycle", lifecycleRunId: "lc_fake_1" });
      expect(got).toContain("lc_fake_1 · Tool Run · active · phase plan");
      expect(got).toContain("Goal: Add docs");
      expect(got).toContain("Artifacts: plan.md");
      expect(got).toContain(`Dashboard: ${base}/#/lifecycle/lc_fake_1`);
      expect(got).toContain(join(fake.directory, ".opencode", "lifecycle"));
      expect(await runTool({ action: "lifecycle", lifecycleRunId: "missing" })).toContain('Error: Lifecycle run "missing" was not found.');
      expect(await runTool({ action: "status" })).toContain("Lifecycle: 1 run(s) · start via RPC available");

      // Guided starts omit the agent override.
      const guided = await runTool({ action: "lifecycle", goal: "Guided work", autonomy: "guided" });
      expect(guided).toContain("Started lifecycle run lc_fake_2 (guided, target released).");
      expect(fake.createSessionCalls.at(-1).agent).toBeUndefined();
      expect(fake.createSessionCalls.at(-1).title).toBe("Lifecycle: Guided work");
    } finally {
      await cleanup();
    }
  });

  test("API exposes lifecycle runs through the plugin server and UI nav", async () => {
    const { fake, cleanup, runTool } = await setupPlugin({ options: { port: 0, pollIntervalMs: 15, leaseMs: 500 } });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      const created = await fetch(`${base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "API lifecycle goal", target: "implemented", autonomy: "autopilot", title: "API Run" }),
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as any;
      expect(createdBody).toMatchObject({ runId: "lc_fake_1", sessionID: "ses_fake_001", existing: false });
      expect(createdBody.run).toMatchObject({ title: "API Run", goal: "API lifecycle goal", status: "active", phase: "plan" });

      const list = (await (await fetch(`${base}/api/lifecycle/runs`)).json()) as any;
      expect(list.canStart).toBe(true);
      expect(list.total).toBe(1);
      expect(list.runs[0].id).toBe("lc_fake_1");

      const detail = (await (await fetch(`${base}/api/lifecycle/runs/lc_fake_1`)).json()) as any;
      expect(detail.run.id).toBe("lc_fake_1");
      expect(detail.artifacts["plan.md"]).toContain("# Plan for lc_fake_1");

      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain('data-nav="lifecycle" href="#/lifecycle"');
      expect(html).toContain("Lifecycle runs");

      const conflictFake = await setupPlugin({
        options: { port: 0, pollIntervalMs: 15 },
        rpcStart: () => ({ ok: false, error: "Session already has lifecycle run lc_x" }),
      });
      try {
        const conflictBase = (await conflictFake.runTool({ action: "ui" })).trim();
        await fetch(`${conflictBase}/api/lifecycle/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ goal: "Conflict" }),
        }).then(async (response) => {
          expect(response.status).toBe(409);
          expect(((await response.json()) as any).error.code).toBe("lifecycle_conflict");
        });
        // Failed start cleans up the created session.
        expect(conflictFake.fake.removeCalls).toHaveLength(1);
      } finally {
        await conflictFake.cleanup();
      }
      void fake;
    } finally {
      await cleanup();
    }
  });

  test("works read-only when RPC is unavailable and survives RPC start errors", async () => {
    const readOnly = await setupPlugin({ options: { port: 0, pollIntervalMs: 15 }, disableRpc: true });
    try {
      const base = (await readOnly.runTool({ action: "ui" })).trim();
      expect(await readOnly.runTool({ action: "status" })).toContain("Lifecycle: 0 run(s) · read-only (needs opencode-lifecycle >= 0.3.0 to start)");
      expect(await readOnly.runTool({ action: "lifecycle" })).toContain("read-only (opencode-lifecycle >= 0.3.0 needed to start runs)");
      const start = await readOnly.runTool({ action: "lifecycle", goal: "Nope" });
      expect(start).toContain("Error: Starting Lifecycle runs requires the opencode-lifecycle plugin (>=0.3.0)");
      const post = await fetch(`${base}/api/lifecycle/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "Nope" }),
      });
      expect(post.status).toBe(501);
      expect(((await post.json()) as any).error.code).toBe("lifecycle_unavailable");
      const list = (await (await fetch(`${base}/api/lifecycle/runs`)).json()) as any;
      expect(list.canStart).toBe(false);
      expect(list.runs).toEqual([]);
    } finally {
      await readOnly.cleanup();
    }
  });

  test("tool and /durflow command relay lifecycle output", async () => {
    const { fake, cleanup, command } = await setupPlugin({ options: { port: 0, pollIntervalMs: 15 } });
    try {
      expect(await runCommand(fake, command, "lifecycle")).toContain("No lifecycle runs found");
      const started = await runCommand(fake, command, "lifecycle start Command goal");
      expect(started).toContain("Started lifecycle run lc_fake_1 (autopilot, target released).");
      expect(started).toContain("Session: ses_fake_001");
      expect(await runCommand(fake, command, "lifecycle")).toContain("Lifecycle runs (1)");
      expect(await runCommand(fake, command, "lifecycle lc_fake_1")).toContain("Goal: Command goal");
      expect(await runCommand(fake, command, "help")).toContain("/durflow lifecycle");
    } finally {
      await cleanup();
    }
  });

  test("built-in durflow/lifecycle-run starts a Lifecycle run and durably waits (timeout path)", async () => {
    const { fake, cleanup, runTool, waitForRun } = await setupPlugin({ options: { port: 0, pollIntervalMs: 15, leaseMs: 500 } });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      const started = await runTool({
        action: "start",
        workflow: "durflow/lifecycle-run",
        input: { goal: "Workflow orchestrated goal", target: "implemented", autonomy: "autopilot", timeoutMs: 60, pollIntervalMs: 10 },
        id: "run_lifecycle_workflow",
      });
      expect(started).toContain("Started run run_lifecycle_workflow (durflow/lifecycle-run");
      const done = await waitForRun(base, "run_lifecycle_workflow", ["completed", "failed"]);
      expect(done.run.status).toBe("completed");
      expect(done.run.output).toMatchObject({
        lifecycleRunId: "lc_fake_1",
        sessionID: "ses_fake_001",
        status: "active",
        phase: "plan",
        timedOut: true,
        title: "Lifecycle: Workflow orchestrated goal",
        goal: "Workflow orchestrated goal",
        artifacts: ["plan.md"],
      });
      expect(done.operations.map((op: any) => [op.kind, op.name, op.status])).toEqual([
        ["lifecycle", "lifecycle.start", "completed"],
        ["lifecycle", "lifecycle.wait", "completed"],
      ]);
      expect(fake.rpcCalls.at(-1)?.input).toMatchObject({ sessionID: "ses_fake_001", goal: "Workflow orchestrated goal", target: "implemented", autonomy: "autopilot" });
    } finally {
      await cleanup();
    }
  });
});

describe("live transcript tool and command surfaces", () => {
  test("tool action=transcript returns agent chat logs for Durflow and Lifecycle runs", async () => {
    const { cleanup, runTool, waitForRun } = await setupPlugin({ options: { port: 0, pollIntervalMs: 15, leaseMs: 500 } });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      expect(await runTool({ action: "help" })).toContain("transcript: read the live/recent agent chat log");

      // Run with no agent/lifecycle steps reports no transcript.
      await runTool({ action: "start", workflow: "durflow/echo", input: { message: "plain" }, id: "run_tx_plain" });
      await waitForRun(base, "run_tx_plain");
      expect(await runTool({ action: "transcript", runId: "run_tx_plain" })).toContain("No agent transcript recorded for run run_tx_plain yet.");

      // Agent step transcript (fake OpenCode context has reasoning + assistant text).
      await runTool({ action: "start", workflow: "durflow/agent", input: { prompt: "Watch the agent work", agent: "general" }, id: "run_tx_agent" });
      const agentDone = await waitForRun(base, "run_tx_agent");
      expect(agentDone.run.status).toBe("completed");
      const transcript = await runTool({ action: "transcript", runId: "run_tx_agent" });
      expect(transcript).toContain("Run run_tx_agent · agent agent · session ses_fake_001 · completed");
      expect(transcript).toContain("Agent chat: idle");
      expect(transcript).toContain(`Dashboard: ${base}/#/runs/run_tx_agent`);
      expect(transcript).toContain("[user");
      expect(transcript).toContain("Watch the agent work");
      expect(transcript).toContain("[assistant");
      expect(transcript).toContain("[thinking] fake reasoning");
      expect(transcript).toContain("Fake agent reply: Watch the agent work");
      // limit=1 keeps only the last message.
      const limited = await runTool({ action: "transcript", runId: "run_tx_agent", limit: 1 });
      expect(limited).toContain("Fake agent reply: Watch the agent work");
      expect(limited).not.toContain("[user");
      expect(limited).toContain("earlier transcript truncated");
      // Explicit unknown session produces a helpful error; known session works.
      expect(await runTool({ action: "transcript", runId: "run_tx_agent", sessionID: "ses_nope" })).toContain("No transcript for session \"ses_nope\"");
      expect(await runTool({ action: "transcript", runId: "run_tx_agent", sessionID: "ses_fake_001" })).toContain("session ses_fake_001");
      expect(await runTool({ action: "transcript" })).toContain("Error: action=transcript requires `runId`");
      expect(await runTool({ action: "transcript", runId: "missing" })).toContain('Run "missing" was not found.');

      // Lifecycle run transcript uses the lifecycle bridge + OpenCode session context.
      const lcStarted = await runTool({ action: "lifecycle", goal: "Lifecycle chat", title: "Chatty" });
      const match = lcStarted.match(/Started lifecycle run (\S+)/);
      expect(match).toBeTruthy();
      const lcRunId = match![1].replace(/\.$/, "");
      const lifeTx = await runTool({ action: "transcript", lifecycleRunId: lcRunId });
      expect(lifeTx).toContain(`Lifecycle run ${lcRunId} · session ses_fake_`);
      expect(lifeTx).toContain("active · phase plan");
      expect(lifeTx).toContain("Agent chat:");
      expect(lifeTx).toContain("[assistant");
      expect(lifeTx).toContain("Fake agent reply:");
      expect(lifeTx).toContain(`Dashboard: ${base}/#/lifecycle/${lcRunId}`);
      expect(await runTool({ action: "transcript", lifecycleRunId: "lc_missing" })).toContain('Error: Lifecycle run "lc_missing" was not found.');
    } finally {
      await cleanup();
    }
  });

  test("works read-only and relays transcript errors for lifecycle runs when session access is unavailable", async () => {
    const readOnly = await setupPlugin({ options: { port: 0, pollIntervalMs: 15 }, disableRpc: true });
    try {
      expect(await readOnly.runTool({ action: "transcript", lifecycleRunId: "lc_none" })).toContain('Error: Lifecycle run "lc_none" was not found.');
      expect(await readOnly.runTool({ action: "transcript" })).toContain("Error: action=transcript requires `runId`");
    } finally {
      await readOnly.cleanup();
    }
  });

  test("/durflow transcript and lifecycle-transcript commands relay chat logs", async () => {
    const { fake, cleanup, command, runTool, waitForRun } = await setupPlugin({ options: { port: 0, pollIntervalMs: 15, leaseMs: 500 } });
    try {
      const base = (await runTool({ action: "ui" })).trim();
      await runTool({ action: "start", workflow: "durflow/agent", input: { prompt: "Command watch" }, id: "run_cmd_agent" });
      await waitForRun(base, "run_cmd_agent");
      expect(await runCommand(fake, command, "help")).toContain("/durflow transcript <runId>");
      const tx = await runCommand(fake, command, "transcript run_cmd_agent");
      expect(tx).toContain("Run run_cmd_agent · agent agent · session ses_fake_001 · completed");
      expect(tx).toContain("Fake agent reply: Command watch");
      expect(await runCommand(fake, command, "transcript run_cmd_agent ses_fake_001")).toContain("Fake agent reply: Command watch");
      expect(await runCommand(fake, command, "transcript")).toContain("Usage: /durflow transcript <runId> [sessionID]");
      expect(await runCommand(fake, command, "transcript run_cmd_agent ses_other")).toContain("No transcript for session");

      const lc = await runTool({ action: "lifecycle", goal: "Command lifecycle chat" });
      const lcRunId = lc.match(/Started lifecycle run (\S+)/)![1].replace(/\.$/, "");
      const lcTx = await runCommand(fake, command, "lifecycle-transcript " + lcRunId);
      expect(lcTx).toContain(`Lifecycle run ${lcRunId} · session ses_fake_`);
      expect(lcTx).toContain("[assistant");
      expect(await runCommand(fake, command, "lifecycle-transcript")).toContain("Usage: /durflow lifecycle-transcript <lifecycleRunId>");
    } finally {
      await cleanup();
    }
  });
});
