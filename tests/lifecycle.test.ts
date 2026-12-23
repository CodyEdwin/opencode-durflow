import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFileLifecycleBridge,
  createOpenCodeLifecycleBridge,
  formatLifecycleRunSummary,
  isLifecycleRunId,
  listLifecycleRuns,
  LIFECYCLE_RPC_ID,
  lifecycleRpcDefinition,
  normalizeLifecycleRun,
  normalizeLifecycleStartOptions,
  normalizeLifecycleWaitOptions,
  readLifecycleRun,
  resolveLifecycleArtifactDir,
  summarizeLifecycleRun,
  type LifecycleBridge,
  type LifecycleRunDetail,
} from "../src/integrations/lifecycle.js";
import { createTestRuntime, tempProject, waitFor } from "./helpers.js";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function writeState(dir: string, id: string, overrides: Record<string, unknown> = {}, artifactDir = ".opencode/lifecycle"): string {
  const runDir = join(dir, artifactDir, "runs", id);
  mkdirSync(runDir, { recursive: true });
  const state: Record<string, unknown> = {
    version: 1,
    id,
    title: `Title ${id}`,
    goal: `Goal ${id}`,
    target: "released",
    autonomy: "autopilot",
    status: "active",
    phase: "build",
    directory: dir,
    sessionID: `ses_${id}`,
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:05:00.000Z",
    tasks: [
      { id: "t1", title: "One", status: "done" },
      { id: "t2", title: "Two", status: "doing" },
      { id: "t3", title: "Three", status: "todo" },
      { id: "t4", title: "Four", status: "skipped", detail: "n/a" },
    ],
    criteria: [
      { id: "c1", text: "First", status: "met", evidence: "tests" },
      { id: "c2", text: "Second", status: "open" },
    ],
    evidence: [
      { id: "e1", name: "test", status: "pass" },
      { id: "e2", name: "lint", status: "fail" },
    ],
    findings: [
      { id: "f1", title: "Open", status: "open", severity: "major" },
      { id: "f2", title: "Resolved", status: "resolved", severity: "minor" },
    ],
    decisions: [{ id: "d1", title: "Pick", choice: "A" }],
    transitions: [
      { from: "plan", to: "build", at: "2026-12-23T10:01:00.000Z", via: "auto" },
      { from: "build", to: "verify", at: "2026-12-23T10:02:00.000Z", via: "tool" },
    ],
    debugHistory: [{ round: 1 }],
    ...overrides,
  };
  writeFileSync(join(runDir, "state.json"), JSON.stringify(state, null, 2), "utf8");
  writeFileSync(join(runDir, "plan.md"), `# Plan ${id}\n`, "utf8");
  writeFileSync(join(runDir, "tasks.md"), `# Tasks ${id}\n`, "utf8");
  return runDir;
}

describe("lifecycle file reader and summaries", () => {
  test("lists, normalizes and summarizes lifecycle runs from state.json + artifacts", () => {
    const dir = tempProject();
    writeState(dir, "lc-old", { updatedAt: "2026-12-23T09:00:00.000Z" });
    writeState(dir, "lc-new", { updatedAt: "2026-12-23T11:00:00.000Z", phase: "verify", status: "awaiting-approval", pendingApproval: { gate: "release", since: "2026-12-23T10:59:00.000Z" } });
    // Non-directories / invalid ids / invalid JSON are ignored.
    mkdirSync(join(dir, ".opencode", "lifecycle", "runs", ".hidden"), { recursive: true });
    mkdirSync(join(dir, ".opencode", "lifecycle", "runs", "bad id"), { recursive: true });
    mkdirSync(join(dir, ".opencode", "lifecycle", "runs", "corrupt"), { recursive: true });
    writeFileSync(join(dir, ".opencode", "lifecycle", "runs", "corrupt", "state.json"), "{nope", "utf8");

    const runs = listLifecycleRuns(dir);
    expect(runs.map((run) => run.id)).toEqual(["lc-new", "lc-old"]);
    const summary = runs[0];
    expect(summary).toMatchObject({
      id: "lc-new",
      title: "Title lc-new",
      goal: "Goal lc-new",
      status: "awaiting-approval",
      phase: "verify",
      target: "released",
      autonomy: "autopilot",
      pendingApproval: { gate: "release" },
    });
    expect(summary.progress).toEqual({
      tasksDone: 1,
      tasksDoing: 1,
      tasksTodo: 1,
      tasksSkipped: 1,
      tasksTotal: 4,
      criteriaMet: 1,
      criteriaTotal: 2,
      evidenceCount: 2,
      evidencePassed: 1,
      evidenceFailed: 1,
      findingsOpen: 1,
      findingsTotal: 2,
      decisions: 1,
      transitions: 2,
      debugRounds: 1,
    });
    // verify is current; plan/build were left via transitions -> done; review/release pending.
    expect(summary.phases).toEqual([
      { id: "plan", label: "Plan", state: "done" },
      { id: "build", label: "Build", state: "done" },
      { id: "verify", label: "Verify", state: "current" },
      { id: "review", label: "Review", state: "pending" },
      { id: "release", label: "Release", state: "pending" },
    ]);

    const detail = readLifecycleRun(dir, "lc-new");
    expect(detail?.summary.id).toBe("lc-new");
    expect(detail?.run.tasks).toHaveLength(4);
    expect(Object.keys(detail!.artifacts).sort()).toEqual(["plan.md", "tasks.md"]);
    expect(detail?.artifacts["plan.md"]).toContain("# Plan lc-new");

    expect(readLifecycleRun(dir, "missing")).toBeUndefined();
    expect(readLifecycleRun(dir, "../escape")).toBeUndefined();
    expect(readLifecycleRun(dir, "bad id")).toBeUndefined();
    expect(isLifecycleRunId("lc-1_2.3")).toBe(true);
    expect(isLifecycleRunId("../x")).toBe(false);
  });

  test("targets determine phase chains, debug is summarized and done marks every phase done", () => {
    const implemented = normalizeLifecycleRun({
      id: "lc-i",
      goal: "do",
      target: "implemented",
      status: "done",
      phase: "review",
      tasks: [],
    })!;
    const implSummary = summarizeLifecycleRun(implemented);
    expect(implSummary.phases.map((p) => p.id)).toEqual(["plan", "build", "verify", "review"]);
    expect(implSummary.phases.every((p) => p.state === "done")).toBe(true);
    expect(implSummary.target).toBe("implemented");

    const operated = normalizeLifecycleRun({
      id: "lc-o",
      goal: "ops",
      target: "operated",
      status: "active",
      phase: "debug",
      debug: { round: 2, symptom: "fails", rootCause: "bug", reproduction: "test", fixPlan: "fix" },
    })!;
    const opSummary = summarizeLifecycleRun(operated);
    expect(opSummary.phases.map((p) => p.id)).toEqual(["plan", "build", "verify", "review", "release", "operate"]);
    expect(opSummary.debug).toEqual({ round: 2, symptom: "fails", rootCause: "bug", reproduction: "test", fixPlan: "fix" });

    const raw = normalizeLifecycleRun({ id: "lc-min", goal: "minimal" })!;
    expect(raw.status).toBe("active");
    expect(raw.phase).toBe("plan");
    expect(raw.target).toBe("released");
    expect(raw.autonomy).toBe("guided");
    expect(normalizeLifecycleRun({ id: "bad id", goal: "x" })).toBeUndefined();
    expect(normalizeLifecycleRun({ id: "lc-x" })).toBeUndefined();
    expect(normalizeLifecycleRun(null)).toBeUndefined();
  });

  test("honors a custom artifactDir from .opencode/lifecycle.json and rejects path traversal ids", () => {
    const dir = tempProject();
    mkdirSync(join(dir, ".opencode"), { recursive: true });
    writeFileSync(join(dir, ".opencode", "lifecycle.json"), JSON.stringify({ artifactDir: "artifacts/lc" }), "utf8");
    writeState(dir, "lc-custom", {}, "artifacts/lc");
    expect(resolveLifecycleArtifactDir(dir)).toBe(join(dir, "artifacts", "lc"));
    expect(listLifecycleRuns(dir).map((r) => r.id)).toEqual(["lc-custom"]);
    expect(readLifecycleRun(dir, "lc-custom")?.artifacts["plan.md"]).toContain("# Plan lc-custom");

    // Malformed config falls back to the default directory.
    const dir2 = tempProject();
    writeFileSync(join(dir2, ".opencode", "lifecycle.json"), "{broken", "utf8");
    expect(resolveLifecycleArtifactDir(dir2)).toBe(join(dir2, ".opencode", "lifecycle"));
  });

  test("file-only bridge reads without lifecycle plugin and reports start unavailable", () => {
    const dir = tempProject();
    writeState(dir, "lc-1");
    const bridge = createFileLifecycleBridge(dir);
    expect(bridge.canStart).toBe(false);
    expect(bridge.list().map((r) => r.id)).toEqual(["lc-1"]);
    expect(bridge.get("lc-1")?.summary.title).toBe("Title lc-1");
    expect(bridge.get("nope")).toBeUndefined();
    expect(() => bridge.startExternal!({ goal: "x" })).toThrow(/opencode-lifecycle plugin/);
    try {
      bridge.startExternal!({ goal: "x" });
    } catch (error: any) {
      expect(error.code).toBe("lifecycle_unavailable");
      expect(error.retryable).toBe(false);
    }
  });

  test("option normalization validates and clamps start/wait options", () => {
    expect(normalizeLifecycleStartOptions({ goal: "  Ship it  " })).toEqual({
      goal: "Ship it",
      target: "released",
      autonomy: "autopilot",
      title: undefined,
    });
    expect(normalizeLifecycleStartOptions({ goal: "x", target: "implemented", autonomy: "guided", title: " T " })).toEqual({
      goal: "x",
      target: "implemented",
      autonomy: "guided",
      title: "T",
    });
    expect(() => normalizeLifecycleStartOptions(undefined as any)).toThrow(/options object/);
    expect(() => normalizeLifecycleStartOptions({ goal: "   " })).toThrow(/non-empty goal/);
    expect(() => normalizeLifecycleStartOptions({ goal: "x", target: "bogus" as any })).toThrow(/Invalid lifecycle target/);
    expect(() => normalizeLifecycleStartOptions({ goal: "x", autonomy: "auto" as any })).toThrow(/Invalid lifecycle autonomy/);

    expect(normalizeLifecycleWaitOptions(undefined)).toEqual({
      pollIntervalMs: 1000,
      timeoutMs: 6 * 60 * 60 * 1000,
      stopOn: ["done", "abandoned", "blocked"],
    });
    expect(normalizeLifecycleWaitOptions({ pollIntervalMs: 1, timeoutMs: -5, stopOn: ["done", "done", "paused"] })).toEqual({
      pollIntervalMs: 10,
      timeoutMs: 0,
      stopOn: ["done", "paused"],
    });
    expect(normalizeLifecycleWaitOptions({ pollIntervalMs: 999999 }).pollIntervalMs).toBe(60000);
    expect(() => normalizeLifecycleWaitOptions({ stopOn: ["nope" as any] })).toThrow(/Invalid lifecycle wait stopOn/);

    const summary = summarizeLifecycleRun(
      normalizeLifecycleRun({
        id: "lc-fmt",
        goal: "Do work",
        status: "blocked",
        statusReason: "needs credentials",
        phase: "build",
        pendingApproval: { gate: "release" },
      })!,
    );
    const text = formatLifecycleRunSummary(summary);
    expect(text).toContain("lc-fmt");
    expect(text).toContain("phase build");
    expect(text).toContain("Reason: needs credentials");
    expect(text).toContain("Pending approval: release");
    expect(text).toContain("Plan ✓ → Build (current)");
  });
});

describe("OpenCode lifecycle bridge (RPC + sessions)", () => {
  function makeOpencodeFake(overrides: { rpcStart?: (input: any) => any; sessionCreate?: (input: any) => any; withRpc?: boolean; sessionContext?: (input: any) => any } = {}) {
    const dir = tempProject();
    const createCalls: any[] = [];
    const removeCalls: any[] = [];
    const rpcCalls: Array<{ defId: string; method: string; input: any }> = [];
    const ctx: any = {
      location: { directory: dir },
      session: {
        create: async (input: any) => {
          createCalls.push(input);
          return overrides.sessionCreate ? overrides.sessionCreate(input) : { id: `ses_created_${createCalls.length}` };
        },
        remove: async (input: any) => {
          removeCalls.push(input);
        },
        ...(overrides.sessionContext ? { context: async (input: any) => overrides.sessionContext!(input) } : {}),
      },
    };
    if (overrides.withRpc !== false) {
      ctx.rpc = (definition: any) => ({
        start: async (input: any) => {
          rpcCalls.push({ defId: definition.id, method: "start", input });
          if (overrides.rpcStart) return overrides.rpcStart(input);
          return {
            ok: true,
            existing: false,
            run: {
              id: "lc_rpc_1",
              title: input.title ?? "RPC run",
              goal: input.goal,
              status: "active",
              phase: "plan",
              target: input.target,
              autonomy: input.autonomy,
              sessionID: input.sessionID,
              createdAt: "2026-12-23T10:00:00.000Z",
              updatedAt: "2026-12-23T10:00:00.000Z",
            },
            message: "Started lifecycle run lc_rpc_1",
          };
        },
      });
    }
    const bridge = createOpenCodeLifecycleBridge(ctx, { directory: dir });
    return { dir, ctx, bridge, createCalls, removeCalls, rpcCalls };
  }

  test("matches the lifecycle RPC contract id and method shapes", () => {
    expect(lifecycleRpcDefinition.id).toBe(LIFECYCLE_RPC_ID);
    expect(Object.keys(lifecycleRpcDefinition.methods).sort()).toEqual(["get", "list", "start", "status"]);
  });

  test("startExternal creates a background session and calls the lifecycle RPC start", async () => {
    const fake = makeOpencodeFake();
    writeState(fake.dir, "lc_rpc_1", { status: "active", phase: "plan", title: "RPC run", goal: "Ship it" });
    expect(fake.bridge.canStart).toBe(true);
    const result = await fake.bridge.startExternal!({ goal: "Ship it", target: "implemented", title: "My title" });
    expect(result.runId).toBe("lc_rpc_1");
    expect(result.sessionID).toBe("ses_created_1");
    expect(result.run.status).toBe("active");
    expect(result.existing).toBe(false);
    expect(fake.createCalls).toEqual([
      {
        title: "Lifecycle: My title",
        agent: "lifecycle-autopilot",
        location: { directory: fake.dir },
        metadata: { durflow: true, integration: "opencode-lifecycle" },
      },
    ]);
    expect(fake.rpcCalls).toEqual([
      {
        defId: "opencode-lifecycle",
        method: "start",
        input: { sessionID: "ses_created_1", goal: "Ship it", target: "implemented", autonomy: "autopilot", title: "My title" },
      },
    ]);
    expect(fake.removeCalls).toEqual([]);

    // Guided runs omit the agent so the lifecycle plugin can pick the phase agent.
    await fake.bridge.startExternal!({ goal: "Guided goal", autonomy: "guided" });
    expect(fake.createCalls[1].agent).toBeUndefined();
    expect(fake.createCalls[1].title).toBe("Lifecycle: Guided goal");
  });

  test("accepts wrapped session create results and removes the session if RPC start fails", async () => {
    const fake = makeOpencodeFake({
      sessionCreate: () => ({ data: { id: "ses_wrapped" } }),
      rpcStart: () => ({ ok: false, error: "Session already has lifecycle run lc_x (active, phase plan)." }),
    });
    const attempt = fake.bridge.startExternal!({ goal: "Conflict" });
    await expect(attempt).rejects.toMatchObject({ code: "lifecycle_conflict", message: expect.stringContaining("already has lifecycle run") });
    expect(fake.removeCalls).toEqual([{ sessionID: "ses_wrapped" }]);

    const bad = makeOpencodeFake({ sessionCreate: () => ({ nothing: true }) });
    await expect(bad.bridge.startExternal!({ goal: "No id" })).rejects.toMatchObject({ code: "lifecycle_error" });
    expect(bad.rpcCalls).toEqual([]);
  });

  test("reads a lifecycle-bound OpenCode session transcript through the bridge", async () => {
    const fake = makeOpencodeFake({
      sessionContext: (_input) => [
        { type: "user", id: "msg_u", text: "Do the lifecycle task", time: { created: 1000 } },
        {
          type: "assistant",
          id: "msg_a",
          time: { created: 1001, completed: 2000 },
          agent: "general",
          model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
          finish: "stop",
          content: [
            { type: "reasoning", text: "Plan the work" },
            { type: "tool", id: "call_1", name: "write", state: { status: "completed", input: { path: "out.txt" }, content: [{ type: "text", text: "ok" }] } },
            { type: "text", text: "DONE" },
          ],
        },
      ],
    });
    expect(typeof fake.bridge.readSessionTranscript).toBe("function");
    const transcript = await fake.bridge.readSessionTranscript!("ses_lifecycle_live");
    expect(transcript.sessionID).toBe("ses_lifecycle_live");
    expect(transcript.status).toBe("idle");
    expect(transcript.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(transcript.messages[1].parts.map((p) => p.type)).toEqual(["reasoning", "tool", "text"]);
    expect((transcript.messages[1].parts[1] as any)).toMatchObject({ name: "write", status: "completed", output: "ok" });

    const unavailable = makeOpencodeFake();
    await expect(unavailable.bridge.readSessionTranscript!("ses_x")).rejects.toMatchObject({
      code: "transcript_unavailable",
      message: expect.stringContaining("session.context"),
    });
  });

  test("RPC errors, invalid responses and missing RPC become clear lifecycle errors", async () => {
    const thrown = makeOpencodeFake({
      rpcStart: () => {
        throw new Error("method not found");
      },
    });
    await expect(thrown.bridge.startExternal!({ goal: "X" })).rejects.toMatchObject({
      code: "lifecycle_unavailable",
      message: expect.stringContaining("opencode-lifecycle >= 0.3.0"),
    });
    expect(thrown.removeCalls).toHaveLength(1);

    const generic = makeOpencodeFake({ rpcStart: () => ({ ok: false, error: "boom" }) });
    await expect(generic.bridge.startExternal!({ goal: "X" })).rejects.toMatchObject({ code: "lifecycle_error", message: "boom" });

    const invalid = makeOpencodeFake({ rpcStart: () => ({ ok: true, run: { nope: true } }) });
    await expect(invalid.bridge.startExternal!({ goal: "X" })).rejects.toMatchObject({ code: "lifecycle_error" });

    const nonObject = makeOpencodeFake({ rpcStart: () => "nope" });
    await expect(nonObject.bridge.startExternal!({ goal: "X" })).rejects.toMatchObject({ code: "lifecycle_error" });

    const noRpc = makeOpencodeFake({ withRpc: false });
    expect(noRpc.bridge.canStart).toBe(false);
    await expect(noRpc.bridge.startExternal!({ goal: "X" })).rejects.toMatchObject({ code: "lifecycle_unavailable" });
    expect(noRpc.createCalls).toEqual([]);
    await expect(async () => normalizeLifecycleStartOptions({ goal: "" })).toThrow();
  });
});

function makeFakeBridge(options: { activeDetail?: Partial<LifecycleRunDetail>; canStart?: boolean; failFirstStart?: boolean } = {}) {
  const detail: LifecycleRunDetail = {
    run: normalizeLifecycleRun({ id: "lc_dyn", title: "Dynamic", goal: "Dynamic goal", status: "active", phase: "build", target: "implemented", autonomy: "autopilot", tasks: [], criteria: [] })!,
    summary: summarizeLifecycleRun(normalizeLifecycleRun({ id: "lc_dyn", title: "Dynamic", goal: "Dynamic goal", status: "active", phase: "build", target: "implemented", autonomy: "autopilot" })!),
    artifacts: { "plan.md": "# Plan" },
    ...options.activeDetail,
  };
  const creates: any[] = [];
  const starts: any[] = [];
  const removes: any[] = [];
  const failNext = { value: options.failFirstStart === true };
  const bridge: LifecycleBridge = {
    directory: "/tmp/fake-project",
    artifactDir: "/tmp/fake-project/.opencode/lifecycle",
    canStart: options.canStart !== false,
    list: () => [detail.summary],
    get: (runId: string) => (runId === detail.summary.id ? detail : undefined),
    createSession: async (input) => {
      creates.push(input);
      return { sessionID: `ses_fake_${creates.length}` };
    },
    deleteSession: async (sessionID) => {
      removes.push(sessionID);
    },
    startRun: async (input) => {
      starts.push(input);
      if (failNext.value) {
        failNext.value = false;
        throw new Error("transient start failure");
      }
      return {
        runId: detail.summary.id,
        sessionID: input.sessionID,
        run: { ...detail.summary, sessionID: input.sessionID },
        message: "started",
        existing: false,
      };
    },
    startExternal: async (input) => {
      const normalized = normalizeLifecycleStartOptions(input);
      const created = await bridge.createSession!({ title: `Lifecycle: ${normalized.title ?? normalized.goal}` });
      return bridge.startRun!({ sessionID: created.sessionID, ...normalized });
    },
  };
  return { bridge, detail, creates, starts, removes, failNext };
}

describe("durable ctx.lifecycle primitives", () => {
  test("start and wait are durable operations with checkpoints and results", async () => {
    const fake = makeFakeBridge();
    const env = createTestRuntime({ lifecycle: fake.bridge });
    env.runtime.register({
      name: "test/lifecycle",
      async handler(ctx) {
        const started = await ctx.lifecycle.start({ goal: "Dynamic goal", target: "implemented", autonomy: "autopilot" });
        const listed = await ctx.lifecycle.list();
        const fetched = await ctx.lifecycle.get(started.runId);
        const waited = await ctx.lifecycle.wait(started.runId, { pollIntervalMs: 10, timeoutMs: 60, stopOn: ["done"] });
        expect(listed).toHaveLength(1);
        expect(fetched?.summary.id).toBe("lc_dyn");
        return { runId: started.runId, sessionID: started.sessionID, status: waited.detail.summary.status, timedOut: waited.timedOut, artifacts: Object.keys(waited.detail.artifacts) };
      },
    });
    env.runtime.createRun({ workflow: "test/lifecycle", input: {} });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail(env.runtime.listRuns({ workflow: "test/lifecycle" }).runs[0].id);
    expect(detail.run.status).toBe("completed");
    expect(fake.creates).toEqual([
      {
        title: "Lifecycle: Dynamic goal",
        agent: "lifecycle-autopilot",
      },
    ]);
    expect(fake.starts[0]).toMatchObject({
      sessionID: "ses_fake_1",
      goal: "Dynamic goal",
      target: "implemented",
      autonomy: "autopilot",
    });
    expect(detail.operations.map((op) => [op.kind, op.name, op.status])).toEqual([
      ["lifecycle", "lifecycle.start", "completed"],
      ["lifecycle", "lifecycle.wait", "completed"],
    ]);
    const startResult = detail.operations[0].result as any;
    expect(startResult).toMatchObject({ runId: "lc_dyn", sessionID: "ses_fake_1", existing: false });
    const opProgress = detail.operations[0].progress as any;
    expect(opProgress).toMatchObject({ v: 1, sessionID: "ses_fake_1", runId: "lc_dyn" });
    const waitProgress = detail.operations[1].progress as any;
    expect(waitProgress).toMatchObject({ v: 1, lastStatus: "active", lastPhase: "build" });
    expect(detail.run.output).toMatchObject({ runId: "lc_dyn", sessionID: "ses_fake_1", status: "active", timedOut: true });
    expect(detail.events.filter((event) => event.type === "step.completed").map((event: any) => event.data.kind)).toEqual(["lifecycle", "lifecycle"]);
    await env.runtime.close();
  });

  test("wait returns when the lifecycle run reaches a stop status without timing out", async () => {
    const fake = makeFakeBridge();
    const env = createTestRuntime({ lifecycle: fake.bridge });
    env.runtime.register({
      name: "test/wait-done",
      async handler(ctx) {
        await ctx.lifecycle.start({ goal: "Dynamic goal", target: "implemented" });
        return ctx.lifecycle.wait("lc_dyn", { pollIntervalMs: 10, timeoutMs: 200, stopOn: ["done"] });
      },
    });
    env.runtime.createRun({ workflow: "test/wait-done" });
    // Flip the shared detail summary/status to done after the wait starts polling.
    setTimeout(() => {
      const run = normalizeLifecycleRun({ ...fake.detail.run, status: "done", phase: "review" })!;
      const nextSummary = summarizeLifecycleRun(run);
      const nextDetail = { run, summary: nextSummary, artifacts: { "review.md": "# Review" } };
      fake.detail.run = nextDetail.run;
      fake.detail.summary = nextDetail.summary;
      fake.detail.artifacts = nextDetail.artifacts;
    }, 25);
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail(env.runtime.listRuns({ workflow: "test/wait-done" }).runs[0].id);
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({ timedOut: false });
    expect((detail.run.output as any).detail.summary.status).toBe("done");
    expect((detail.run.output as any).detail.artifacts).toEqual({ "review.md": "# Review" });
    await env.runtime.close();
  });

  test("start retries after a transient failure without creating a duplicate session", async () => {
    const fake = makeFakeBridge({ failFirstStart: true });
    const env = createTestRuntime({ lifecycle: fake.bridge });
    env.runtime.register({
      name: "test/retry-start",
      async handler(ctx) {
        return ctx.lifecycle.start({ goal: "Dynamic goal" });
      },
    });
    env.runtime.createRun({ workflow: "test/retry-start" });
    await env.runtime.drain();
    const run = env.runtime.listRuns({ workflow: "test/retry-start" }).runs[0];
    const detail = env.runtime.getRunDetail(run.id);
    expect(detail.run.status).toBe("completed");
    expect(fake.creates).toHaveLength(1);
    expect(fake.starts).toHaveLength(2);
    expect(fake.starts[0].sessionID).toBe(fake.starts[1].sessionID);
    expect((detail.operations[0].result as any).sessionID).toBe("ses_fake_1");
    await env.runtime.close();
  });

  test("crash during start reuses the checkpointed session and resumes after reclaim", async () => {
    const started = deferred();
    const gate = deferred();
    let attempt = 0;
    const createCalls: any[] = [];
    const startCalls: any[] = [];
    const summary = summarizeLifecycleRun(
      normalizeLifecycleRun({ id: "lc_crash", title: "Crash", goal: "Crash goal", status: "done", phase: "review", tasks: [] })!,
    );
    const bridge: LifecycleBridge = {
      directory: "/tmp/fake",
      artifactDir: "/tmp/fake/.opencode/lifecycle",
      canStart: true,
      list: () => [summary],
      get: (runId) => (runId === "lc_crash" ? { run: normalizeLifecycleRun({ id: "lc_crash", goal: "Crash goal", status: "done", phase: "review" })!, summary, artifacts: {} } : undefined),
      createSession: async (input) => {
        createCalls.push(input);
        return { sessionID: "ses_checkpointed" };
      },
      startRun: async (input) => {
        attempt += 1;
        startCalls.push({ ...input, attempt });
        if (attempt === 1) {
          started.resolve();
          await gate.promise;
          throw new Error("unreachable after abort");
        }
        return { runId: "lc_crash", sessionID: input.sessionID, run: summary, message: "started", existing: false };
      },
    };
    const envA = createTestRuntime({ lifecycle: bridge, instanceId: "worker-a", leaseMs: 60000, pollIntervalMs: 15 });
    envA.runtime.register({
      name: "test/crash-start",
      async handler(ctx) {
        const s = await ctx.lifecycle.start({ goal: "Crash goal" });
        return ctx.lifecycle.wait(s.runId, { pollIntervalMs: 10, timeoutMs: 100, stopOn: ["done"] });
      },
    });
    envA.runtime.start();
    envA.runtime.createRun({ workflow: "test/crash-start", id: "run_crash" });
    await started.promise;
    await waitFor(() => (envA.runtime.getRunDetail("run_crash").operations[0]?.progress ? true : undefined), { timeoutMs: 1000 });
    // Simulate worker crash: abort in-flight work, releasing the run as pending with its checkpoint intact.
    await envA.runtime.stop({ abort: true });
    const afterCrashDetail = envA.runtime.getRunDetail("run_crash");
    expect(afterCrashDetail.run.status).toBe("pending");
    expect(afterCrashDetail.operations[0].status).toBe("running");
    expect(afterCrashDetail.operations[0].progress).toMatchObject({ v: 1, sessionID: "ses_checkpointed" });
    expect(afterCrashDetail.events.some((event) => event.type === "run.released")).toBe(true);
    await envA.runtime.close();

    const envB = createTestRuntime({ lifecycle: bridge, dbPath: envA.dbPath, directory: envA.directory, instanceId: "worker-b", leaseMs: 60000, pollIntervalMs: 15 });
    envB.runtime.register({
      name: "test/crash-start",
      async handler(ctx) {
        const s = await ctx.lifecycle.start({ goal: "Crash goal" });
        return ctx.lifecycle.wait(s.runId, { pollIntervalMs: 10, timeoutMs: 100, stopOn: ["done"] });
      },
    });
    try {
      await envB.runtime.drain();
      const detail = envB.runtime.getRunDetail("run_crash");
      expect(detail.run.status).toBe("completed");
      expect(createCalls).toHaveLength(1);
      expect(startCalls).toHaveLength(2);
      expect(startCalls[0].sessionID).toBe("ses_checkpointed");
      expect(startCalls[1].sessionID).toBe("ses_checkpointed");
      expect((detail.operations[0].result as any).sessionID).toBe("ses_checkpointed");
      expect(detail.events.some((event) => event.type === "run.resumed")).toBe(true);
      expect(detail.operations[0].attempts).toBe(2);
    } finally {
      await envB.runtime.close();
    }
  });

  test("missing RunContext lifecycle bridge degrades read-only, start/wait fail clearly, and invalid input fails", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "test/no-bridge",
      async handler(ctx) {
        expect(await ctx.lifecycle.list()).toEqual([]);
        expect(await ctx.lifecycle.get("lc_x")).toBeUndefined();
        await ctx.lifecycle.start({ goal: "x" });
        return "unreachable";
      },
    });
    env.runtime.createRun({ workflow: "test/no-bridge" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail(env.runtime.listRuns({ workflow: "test/no-bridge" }).runs[0].id);
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.code).toBe("lifecycle_unavailable");
    expect(detail.operations[0]).toMatchObject({ kind: "lifecycle", name: "lifecycle.start", status: "failed" });

    env.runtime.register({
      name: "test/invalid-lifecycle",
      async handler(ctx) {
        await ctx.lifecycle.start({ goal: "" });
        return "unreachable";
      },
    });
    env.runtime.createRun({ workflow: "test/invalid-lifecycle" });
    await env.runtime.drain();
    const invalid = env.runtime.getRunDetail(env.runtime.listRuns({ workflow: "test/invalid-lifecycle" }).runs[0].id);
    expect(invalid.run.status).toBe("failed");
    expect(invalid.run.error?.code).toBe("lifecycle_invalid");

    env.runtime.register({
      name: "test/wait-missing",
      async handler(ctx) {
        return ctx.lifecycle.wait("../bad", { pollIntervalMs: 10, timeoutMs: 50 });
      },
    });
    env.runtime.createRun({ workflow: "test/wait-missing" });
    await env.runtime.drain();
    const badWait = env.runtime.getRunDetail(env.runtime.listRuns({ workflow: "test/wait-missing" }).runs[0].id);
    expect(badWait.run.status).toBe("failed");
    expect(badWait.run.error?.code).toBe("lifecycle_invalid");
    await env.runtime.close();
  });

  test("wait fails clearly when the lifecycle run disappears and can be cancelled while polling", async () => {
    const fake = makeFakeBridge();
    const env = createTestRuntime({ lifecycle: fake.bridge });
    env.runtime.register({
      name: "test/wait-gone",
      async handler(ctx) {
        return ctx.lifecycle.wait("lc_unknown", { pollIntervalMs: 10, timeoutMs: 100 });
      },
    });
    env.runtime.createRun({ workflow: "test/wait-gone" });
    await env.runtime.drain();
    const gone = env.runtime.getRunDetail(env.runtime.listRuns({ workflow: "test/wait-gone" }).runs[0].id);
    expect(gone.run.status).toBe("failed");
    expect(gone.run.error?.code).toBe("lifecycle_not_found");

    const blocking = makeFakeBridge();
    blocking.bridge.get = (runId) => {
      if (runId !== "lc_dyn") return undefined;
      return blocking.detail;
    };
    const env2 = createTestRuntime({ lifecycle: blocking.bridge, pollIntervalMs: 15 });
    env2.runtime.register({
      name: "test/wait-cancel",
      async handler(ctx) {
        await ctx.lifecycle.start({ goal: "Dynamic goal" });
        return ctx.lifecycle.wait("lc_dyn", { pollIntervalMs: 5000, timeoutMs: 0, stopOn: ["done"] });
      },
    });
    env2.runtime.start();
    env2.runtime.createRun({ workflow: "test/wait-cancel", id: "run_lc_cancel" });
    await waitFor(() => (env2.runtime.getRunDetail("run_lc_cancel").operations[1]?.status === "running" ? true : undefined), { timeoutMs: 2000 });
    env2.runtime.cancel("run_lc_cancel", "stop waiting");
    await waitFor(() => (env2.runtime.getRun("run_lc_cancel")?.status === "cancelled" ? true : undefined), { timeoutMs: 2000 });
    const cancelled = env2.runtime.getRunDetail("run_lc_cancel");
    expect(cancelled.run.status).toBe("cancelled");
    expect(cancelled.run.error?.message).toContain("stop waiting");
    await env2.runtime.close();
    await env.runtime.close();
  });

  test("runtime live-fetches transcripts for active lifecycle sessions", async () => {
    const fake = makeFakeBridge();
    let calls = 0;
    fake.bridge.readSessionTranscript = async (sessionID) => {
      calls += 1;
      return {
        sessionID,
        status: "running",
        updatedAt: 777,
        totalMessages: 2,
        truncated: false,
        messages: [
          { id: "msg_u", role: "user", parts: [{ type: "text", text: "Dynamic goal" }] },
          { id: "msg_a", role: "assistant", parts: [{ type: "reasoning", text: "Working on it" }, { type: "text", text: "partial" }] },
        ],
      };
    };
    const env = createTestRuntime({ lifecycle: fake.bridge, pollIntervalMs: 10, transcriptPollIntervalMs: 25 });
    env.runtime.register({
      name: "test/lc-active",
      async handler(ctx) {
        const started = await ctx.lifecycle.start({ goal: "Dynamic goal" });
        return ctx.lifecycle.wait(started.runId, { pollIntervalMs: 5000, timeoutMs: 0, stopOn: ["done"] });
      },
    });
    env.runtime.start();
    env.runtime.createRun({ workflow: "test/lc-active", id: "run_lc_active" });
    try {
      await waitFor(() => {
        const detail = env.runtime.getRunDetail("run_lc_active");
        return detail.operations.length === 2 && detail.operations[1]?.status === "running" ? true : undefined;
      }, { timeoutMs: 2000, intervalMs: 15 });
      const live = await env.runtime.getRunTranscripts("run_lc_active");
      expect(live.runStatus).toBe("running");
      expect(live.transcripts).toHaveLength(1);
      expect(live.transcripts[0]).toMatchObject({
        sessionID: "ses_fake_1",
        kind: "lifecycle",
        lifecycleRunId: "lc_dyn",
        active: true,
        operationStatus: "running",
        operationSeqs: [0, 1],
      });
      expect(live.transcripts[0].transcript.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(calls).toBeGreaterThanOrEqual(1);
      // Snapshot persisted for fallback when the session is no longer live.
      expect(env.runtime.store.listTranscripts("run_lc_active").length).toBeGreaterThanOrEqual(1);
      env.runtime.cancel("run_lc_active", "done watching");
      await waitFor(() => (env.runtime.getRun("run_lc_active")?.status === "cancelled" ? true : undefined), { timeoutMs: 2000 });
    } finally {
      await env.runtime.close({ abort: true });
    }
  });

  test("built-in durflow/lifecycle-run starts a run and waits for it", async () => {
    const fake = makeFakeBridge();
    fake.detail.run = normalizeLifecycleRun({ id: "lc_dyn", title: "Dynamic", goal: "Dynamic goal", status: "done", phase: "review", target: "implemented", autonomy: "autopilot", tasks: [], criteria: [] })!;
    fake.detail.summary = summarizeLifecycleRun(fake.detail.run);
    const env = createTestRuntime({ lifecycle: fake.bridge });
    const { builtinWorkflows } = await import("../src/workflows/builtin.js");
    env.runtime.replaceWorkflows(builtinWorkflows());
    env.runtime.createRun({ workflow: "durflow/lifecycle-run", id: "run_builtin_lc", input: { goal: "Ship integration", target: "implemented", timeoutMs: 200, pollIntervalMs: 10 } });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_builtin_lc");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({
      lifecycleRunId: "lc_dyn",
      sessionID: "ses_fake_1",
      status: "done",
      phase: "review",
      timedOut: false,
      title: "Dynamic",
      goal: "Dynamic goal",
      artifacts: ["plan.md"],
    });
    expect(detail.events.some((event) => event.type === "log" && (event.data as any).message === "Lifecycle run started")).toBe(true);

    // Runtime transcript aggregation includes the lifecycle session (deduped across start+wait ops).
    fake.bridge.readSessionTranscript = async (sessionID) => ({
      sessionID,
      status: "idle",
      updatedAt: 123,
      totalMessages: 1,
      truncated: false,
      messages: [
        { id: "msg_u", role: "user", parts: [{ type: "text", text: "Ship integration" }] },
        { id: "msg_a", role: "assistant", finish: "stop", parts: [{ type: "text", text: "DONE" }] },
      ],
    });
    const transcripts = await env.runtime.getRunTranscripts("run_builtin_lc");
    expect(transcripts.runStatus).toBe("completed");
    expect(transcripts.transcripts).toHaveLength(1);
    expect(transcripts.transcripts[0]).toMatchObject({
      sessionID: "ses_fake_1",
      kind: "lifecycle",
      lifecycleRunId: "lc_dyn",
      active: false,
      operationStatus: "completed",
      operationSeqs: [0, 1],
    });
    expect(transcripts.transcripts[0].transcript.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    await env.runtime.close();
  });
});
