import { describe, expect, test } from "bun:test";
import {
  DurflowError,
  RunConflictError,
  RunNotFoundError,
  WorkflowNotFoundError,
  WorkflowValidationError,
} from "../src/core/errors.js";
import type { EventRecord } from "../src/core/types.js";
import type { WorkflowDefinition } from "../src/workflows/types.js";
import { createTestRuntime, seedRun, waitFor } from "./helpers.js";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("runtime basics", () => {
  test("runs a workflow, journals each step and emits lifecycle events", async () => {
    const env = createTestRuntime();
    const calls: string[] = [];
    const definition: WorkflowDefinition = {
      name: "demo/basic",
      description: "basic workflow",
      inputExample: { n: 2 },
      async handler(ctx, input) {
        const a = await ctx.step("a", () => {
          calls.push("a");
          return 1;
        });
        const b = await ctx.step("b", async ({ attempt }) => {
          calls.push("b");
          return { attempt, sum: a + (input?.n ?? 0) };
        });
        return { b };
      },
    };
    env.runtime.register(definition);
    expect(env.runtime.hasWorkflow("demo/basic")).toBe(true);
    expect(env.runtime.listWorkflows()).toEqual([
      { name: "demo/basic", description: "basic workflow", inputExample: { n: 2 }, builtIn: false, source: undefined },
    ]);

    const created = env.runtime.createRun({ workflow: "demo/basic", input: { n: 2 }, id: "run_basic" });
    expect(created.status).toBe("pending");
    expect(created.id).toBe("run_basic");
    expect(env.runtime.getRun("run_basic")?.status).toBe("pending");

    await env.runtime.drain();
    expect(calls).toEqual(["a", "b"]);
    const detail = env.runtime.getRunDetail("run_basic");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ b: { attempt: 1, sum: 3 } });
    expect(detail.run.startedAt).toBe(env.clock.time);
    expect(detail.run.finishedAt).toBe(env.clock.time);
    expect(detail.run.waitingFor).toBeUndefined();
    expect(detail.run.cancelRequested).toBe(false);
    expect(detail.operations.map((op) => [op.seq, op.kind, op.name, op.status, op.attempts])).toEqual([
      [0, "step", "a", "completed", 1],
      [1, "step", "b", "completed", 1],
    ]);
    expect(detail.operations[0].result).toBe(1);
    expect(detail.operations[1].result).toEqual({ attempt: 1, sum: 3 });
    expect(detail.events.map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
      "step.started",
      "step.completed",
      "step.started",
      "step.completed",
      "run.completed",
    ]);
    expect(detail.signals).toEqual([]);
    expect(env.runtime.getStats().counts.completed).toBe(1);
    expect(env.runtime.getStats().active).toBe(0);
    await env.runtime.close();
  });

  test("createRun validates workflows, inputs, ids and reports conflicts", async () => {
    const env = createTestRuntime();
    env.runtime.register({ name: "demo/empty", async handler() { return undefined; } });
    expect(() => env.runtime.createRun({ workflow: "", input: {} })).toThrow(DurflowError);
    expect(() => env.runtime.createRun({ workflow: "nope", input: {} })).toThrow(WorkflowNotFoundError);
    expect(() => env.runtime.createRun({ workflow: "demo/empty", input: 10n })).toThrow(/JSON serializable/);
    const circular: any = {};
    circular.self = circular;
    expect(() => env.runtime.createRun({ workflow: "demo/empty", input: circular })).toThrow(/JSON serializable/);
    expect(() => env.runtime.createRun({ workflow: "demo/empty", id: "bad id" })).toThrow(DurflowError);
    expect(() => env.runtime.createRun({ workflow: "demo/empty", id: "-bad" })).toThrow(DurflowError);
    expect(() => env.runtime.createRun({ workflow: "demo/empty", metadata: [] as any })).toThrow(/metadata/);

    const first = env.runtime.createRun({ workflow: "demo/empty" });
    expect(first.id).toMatch(/^run_[0-9a-f]{16}$/);
    expect(first.input).toBeNull();
    const custom = env.runtime.createRun({ workflow: "demo/empty", id: "my-run_1:ok", metadata: { a: 1 } });
    expect(custom.id).toBe("my-run_1:ok");
    expect(custom.metadata).toEqual({ a: 1 });
    expect(() => env.runtime.createRun({ workflow: "demo/empty", id: "my-run_1:ok" })).toThrow(RunConflictError);

    await env.runtime.drain();
    const firstDetail = env.runtime.getRunDetail(first.id);
    expect(firstDetail.run.status).toBe("completed");
    expect(firstDetail.run.output).toBeUndefined();
    expect(firstDetail.run.error).toBeUndefined();
    expect(env.runtime.getRunDetail("my-run_1:ok").run.status).toBe("completed");
    expect(() => env.runtime.getRunDetail("missing")).toThrow(RunNotFoundError);
    expect(() => env.runtime.requireRun("missing")).toThrow(RunNotFoundError);
    await env.runtime.close();
  });

  test("registry validation, replacement and ordering", async () => {
    const env = createTestRuntime();
    expect(() => env.runtime.register({ name: "", handler: () => undefined })).toThrow(WorkflowValidationError);
    expect(() => env.runtime.register({ name: "bad name!", handler: () => undefined })).toThrow(WorkflowValidationError);
    expect(() => env.runtime.register({ name: "ok", handler: "not-a-function" as any })).toThrow(WorkflowValidationError);
    expect(() => env.runtime.register({ name: "ok", description: 5 as any, handler: () => undefined })).toThrow(WorkflowValidationError);
    expect(() => env.runtime.register({ name: "-leading", handler: () => undefined })).toThrow(WorkflowValidationError);

    env.runtime.registerMany([
      { name: "zeta", description: "z", handler: () => 1 },
      { name: "durflow/built-in", description: "b", builtIn: true, handler: () => 2 },
      { name: "alpha", description: "a", handler: () => 3 },
    ]);
    expect(env.runtime.listWorkflows().map((wf) => [wf.name, wf.builtIn])).toEqual([
      ["alpha", false],
      ["zeta", false],
      ["durflow/built-in", true],
    ]);
    expect(() =>
      env.runtime.replaceWorkflows([
        { name: "dup", handler: () => 1 },
        { name: "dup", handler: () => 2 },
      ]),
    ).toThrow(/Duplicate workflow name/);
    // Registry unchanged after failed replace
    expect(env.runtime.hasWorkflow("dup")).toBe(false);
    expect(env.runtime.hasWorkflow("alpha")).toBe(true);

    const replaced = env.runtime.replaceWorkflows([
      { name: "one", handler: () => 1 },
      { name: "two", handler: () => 2, builtIn: true },
    ]);
    expect(replaced.map((wf) => wf.name)).toEqual(["one", "two"]);
    expect(env.runtime.hasWorkflow("alpha")).toBe(false);
    env.runtime.register({ name: "one", description: "overridden", handler: () => 10 });
    expect(env.runtime.getWorkflow("one")?.description).toBe("overridden");

    // A run whose workflow disappears before execution fails cleanly.
    env.runtime.createRun({ workflow: "one", id: "run_gone" });
    env.runtime.replaceWorkflows([]);
    await env.runtime.drain();
    const gone = env.runtime.getRunDetail("run_gone");
    expect(gone.run.status).toBe("failed");
    expect(gone.run.error?.code).toBe("workflow_not_found");
    expect(gone.run.error?.name).toBe("WorkflowNotFoundError");
    expect(gone.events.map((event) => event.type)).toEqual(["run.created", "run.started", "run.failed"]);
    await env.runtime.close();
  });

  test("listRuns returns totals and applies filters", async () => {
    const env = createTestRuntime();
    const names = ["one", "two", "three"];
    for (const name of names) {
      env.runtime.register({
        name: `demo/${name}`,
        async handler(ctx) {
          await ctx.signal("hold");
          return name;
        },
      });
    }
    env.runtime.createRun({ workflow: "demo/one", id: "r1", input: { tag: "alpha" } });
    env.runtime.createRun({ workflow: "demo/two", id: "r2", input: { tag: "beta" } });
    env.runtime.createRun({ workflow: "demo/two", id: "r3", input: { tag: "alpha" } });
    await env.runtime.drain();
    const all = env.runtime.listRuns();
    expect(all.total).toBe(3);
    expect(all.runs).toHaveLength(3);
    expect(env.runtime.listRuns({ workflow: "demo/two" }).total).toBe(2);
    expect(env.runtime.listRuns({ search: "alpha" }).total).toBe(2);
    expect(env.runtime.listRuns({ status: "running" }).runs).toEqual([]);
    expect(env.runtime.listRuns({ limit: 1 }).runs).toHaveLength(1);
    expect(env.runtime.listRuns({ status: "waiting" }).total).toBe(3);
    expect(env.runtime.listRuns({ status: "waiting" }).runs.map((run) => run.id).sort()).toEqual(["r1", "r2", "r3"]);
    await env.runtime.close();
  });
});

describe("replay and crash recovery", () => {
  test("reclaims an expired lease and replays completed operations without re-executing them", async () => {
    const env = createTestRuntime();
    const clockNow = env.clock.time;
    seedRun(env.runtime.store, {
      id: "run_crash",
      workflow: "demo/replay",
      input: { n: 5 },
      status: "running",
      startedAt: clockNow - 500,
      leaseOwner: "dead-worker",
      leaseExpiresAt: clockNow - 100,
      currentSeq: 2,
      ops: [
        { seq: 0, name: "first", status: "completed", attempts: 1, result: { cached: true } },
        { seq: 1, name: "second", status: "running", attempts: 1 },
      ],
    });

    let firstCalls = 0;
    let secondCalls = 0;
    env.runtime.register({
      name: "demo/replay",
      async handler(ctx, input) {
        const first = await ctx.step("first", () => {
          firstCalls += 1;
          throw new Error("completed step must not re-execute");
        });
        const second = await ctx.step("second", ({ attempt }) => {
          secondCalls += 1;
          return { ok: true, attempt, n: input.n };
        });
        return { first, second };
      },
    });

    await env.runtime.drain();
    expect(firstCalls).toBe(0);
    expect(secondCalls).toBe(1);
    const detail = env.runtime.getRunDetail("run_crash");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ first: { cached: true }, second: { ok: true, attempt: 2, n: 5 } });
    expect(detail.operations.map((op) => [op.seq, op.status, op.attempts])).toEqual([
      [0, "completed", 1],
      [1, "completed", 2],
    ]);
    expect(detail.events.some((event) => event.type === "run.reclaimed")).toBe(true);
    expect(detail.events.some((event) => event.type === "run.completed")).toBe(true);
    expect(detail.run.leaseOwner).toBeUndefined();
    expect(detail.run.leaseExpiresAt).toBeUndefined();
    await env.runtime.close();
  });

  test("a step that was in-flight during a crash gets one recovery attempt; repeated crashes fail cleanly", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    seedRun(env.runtime.store, {
      id: "run_inflight",
      workflow: "demo/inflight",
      status: "running",
      startedAt: now - 100,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [{ seq: 0, name: "work", status: "running", attempts: 1 }],
    });
    seedRun(env.runtime.store, {
      id: "run_crashloop",
      workflow: "demo/inflight",
      status: "running",
      startedAt: now - 100,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [{ seq: 0, name: "work", status: "running", attempts: 2 }],
    });
    let calls = 0;
    env.runtime.register({
      name: "demo/inflight",
      async handler(ctx) {
        return ctx.step("work", () => {
          calls += 1;
          return "recovered";
        });
      },
    });
    await env.runtime.drain();
    expect(calls).toBe(1);
    const recovered = env.runtime.getRunDetail("run_inflight");
    expect(recovered.run.status).toBe("completed");
    expect(recovered.run.output).toBe("recovered");
    expect(recovered.operations[0].attempts).toBe(2);

    const exhausted = env.runtime.getRunDetail("run_crashloop");
    expect(exhausted.run.status).toBe("failed");
    expect(exhausted.run.error?.code).toBe("step_attempts_exhausted");
    expect(exhausted.operations[0].status).toBe("failed");
    expect(exhausted.operations[0].attempts).toBe(2);
    expect(exhausted.events.some((event) => event.type === "step.failed")).toBe(true);
    await env.runtime.close();
  });

  test("does not steal an active lease and reclaims only after it expires", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    seedRun(env.runtime.store, {
      id: "run_leased",
      workflow: "demo/leased",
      status: "running",
      startedAt: now - 50,
      leaseOwner: "alive-worker",
      leaseExpiresAt: now + 1000,
    });
    let calls = 0;
    env.runtime.register({
      name: "demo/leased",
      async handler() {
        calls += 1;
        return "done";
      },
    });
    await env.runtime.drain();
    expect(calls).toBe(0);
    expect(env.runtime.getRun("run_leased")?.status).toBe("running");
    env.clock.advance(999);
    await env.runtime.drain();
    expect(calls).toBe(0);
    env.clock.advance(2);
    await env.runtime.drain();
    expect(calls).toBe(1);
    expect(env.runtime.getRun("run_leased")?.status).toBe("completed");
    await env.runtime.close();
  });

  test("detects workflow history non-determinism instead of silently corrupting a run", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    seedRun(env.runtime.store, {
      id: "run_nd",
      workflow: "demo/nd",
      status: "running",
      startedAt: now - 100,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [{ seq: 0, name: "original", status: "completed", attempts: 1, result: "old" }],
    });
    let calls = 0;
    env.runtime.register({
      name: "demo/nd",
      async handler(ctx) {
        return ctx.step("renamed", () => {
          calls += 1;
          return "new";
        });
      },
    });
    await env.runtime.drain();
    expect(calls).toBe(0);
    const detail = env.runtime.getRunDetail("run_nd");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.code).toBe("non_determinism");
    expect(detail.run.error?.message).toContain("history recorded step \"original\"");
    expect(detail.run.error?.message).toContain("requested step \"renamed\"");
    expect(detail.operations[0].result).toBe("old");
    expect(detail.events.some((event) => event.type === "run.failed")).toBe(true);
    await env.runtime.close();
  });

  test("detects operation kind mismatches as non-determinism", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    seedRun(env.runtime.store, {
      id: "run_nd2",
      workflow: "demo/nd2",
      status: "running",
      startedAt: now - 100,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [{ seq: 0, kind: "step", name: "first", status: "completed", attempts: 1, result: 1 }],
    });
    env.runtime.register({
      name: "demo/nd2",
      async handler(ctx) {
        return ctx.sleep(1);
      },
    });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_nd2");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.code).toBe("non_determinism");
    expect(detail.run.error?.message).toContain("recorded step \"first\"");
    expect(detail.run.error?.message).toContain("requested sleep \"sleep\"");
    await env.runtime.close();
  });
});

describe("retries, timeouts and checkpoints", () => {
  test("retries failed steps with backoff and records attempts", async () => {
    const env = createTestRuntime();
    let calls = 0;
    env.runtime.register({
      name: "demo/retry",
      async handler(ctx) {
        return ctx.step(
          "flaky",
          () => {
            calls += 1;
            if (calls < 3) throw new Error(`fail #${calls}`);
            return "ok";
          },
          { retries: 2, retryDelayMs: 2, backoffFactor: 1 },
        );
      },
    });
    env.runtime.createRun({ workflow: "demo/retry", id: "run_retry" });
    await env.runtime.drain();
    expect(calls).toBe(3);
    const detail = env.runtime.getRunDetail("run_retry");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toBe("ok");
    expect(detail.operations[0]).toMatchObject({ status: "completed", attempts: 3, result: "ok" });
    expect(detail.events.filter((event) => event.type === "step.started")).toHaveLength(3);
    expect(detail.events.filter((event) => event.type === "step.retrying")).toHaveLength(2);
    expect(detail.events.filter((event) => event.type === "step.completed")).toHaveLength(1);
    await env.runtime.close();
  });

  test("exhausted retries fail the step and the run with the last error", async () => {
    const env = createTestRuntime();
    let calls = 0;
    env.runtime.register({
      name: "demo/fail",
      async handler(ctx) {
        return ctx.step(
          "always-broken",
          () => {
            calls += 1;
            throw new Error(`nope ${calls}`);
          },
          { retries: 1, retryDelayMs: 1 },
        );
      },
    });
    env.runtime.createRun({ workflow: "demo/fail", id: "run_fail" });
    await env.runtime.drain();
    expect(calls).toBe(2);
    const detail = env.runtime.getRunDetail("run_fail");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error).toMatchObject({ name: "Error", message: "nope 2" });
    expect(detail.run.output).toBeUndefined();
    expect(detail.operations[0]).toMatchObject({ status: "failed", attempts: 2 });
    expect(detail.operations[0].error?.message).toBe("nope 2");
    expect(detail.events.filter((event) => event.type === "step.retrying")).toHaveLength(1);
    expect(detail.events.filter((event) => event.type === "step.failed")).toHaveLength(1);
    expect(detail.events.at(-1)?.type).toBe("run.failed");
    await env.runtime.close();
  });

  test("non-retryable errors stop immediately", async () => {
    const env = createTestRuntime();
    let calls = 0;
    env.runtime.register({
      name: "demo/noretry",
      async handler(ctx) {
        return ctx.step(
          "bad-request",
          () => {
            calls += 1;
            const error = new Error("invalid credentials") as Error & { retryable?: boolean };
            error.retryable = false;
            throw error;
          },
          { retries: 5, retryDelayMs: 1 },
        );
      },
    });
    env.runtime.createRun({ workflow: "demo/noretry", id: "run_noretry" });
    await env.runtime.drain();
    expect(calls).toBe(1);
    const detail = env.runtime.getRunDetail("run_noretry");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.message).toBe("invalid credentials");
    expect(detail.events.filter((event) => event.type === "step.retrying")).toHaveLength(0);
    await env.runtime.close();
  });

  test("step timeout aborts the attempt and records StepTimeoutError", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/timeout",
      async handler(ctx) {
        return ctx.step(
          "hang",
          ({ signal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
            }),
          { timeoutMs: 25, retries: 0 },
        );
      },
    });
    env.runtime.createRun({ workflow: "demo/timeout", id: "run_timeout" });
    const started = Date.now();
    await env.runtime.drain();
    expect(Date.now() - started).toBeLessThan(2_000);
    const detail = env.runtime.getRunDetail("run_timeout");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.name).toBe("StepTimeoutError");
    expect(detail.run.error?.code).toBe("step_timeout");
    expect(detail.operations[0].status).toBe("failed");
    expect(detail.operations[0].attempts).toBe(1);
    await env.runtime.close();
  });

  test("a step that ignores its abort signal still times out", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/timeout2",
      async handler(ctx) {
        return ctx.step("stuck", () => new Promise(() => undefined), { timeoutMs: 15, retries: 0 });
      },
    });
    env.runtime.createRun({ workflow: "demo/timeout2", id: "run_timeout2" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_timeout2");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.name).toBe("StepTimeoutError");
    await env.runtime.close();
  });

  test("checkpoint progress is persisted and delivered to the next attempt", async () => {
    const env = createTestRuntime();
    const seen: unknown[] = [];
    let calls = 0;
    env.runtime.register({
      name: "demo/checkpoint",
      async handler(ctx) {
        return ctx.step<{ stage: number }, { stage: number }>(
          "progress",
          async ({ progress, checkpoint }) => {
            calls += 1;
            seen.push(progress);
            if (calls === 1) {
              await checkpoint({ stage: 1 });
              throw new Error("worker-side hiccup");
            }
            expect(progress).toEqual({ stage: 1 });
            await checkpoint({ stage: 2 });
            return { stage: 2 };
          },
          { retries: 1, retryDelayMs: 1 },
        );
      },
    });
    env.runtime.createRun({ workflow: "demo/checkpoint", id: "run_checkpoint" });
    await env.runtime.drain();
    expect(calls).toBe(2);
    expect(seen).toEqual([undefined, { stage: 1 }]);
    const detail = env.runtime.getRunDetail("run_checkpoint");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ stage: 2 });
    expect(detail.operations[0]).toMatchObject({ status: "completed", attempts: 2, progress: { stage: 2 } });
    await env.runtime.close();
  });

  test("fsync-free reliability: a step may catch a previous failed attempt via cached history", async () => {
    const env = createTestRuntime();
    let attempts = 0;
    env.runtime.register({
      name: "demo/durable-throw",
      async handler(ctx) {
        // A step with retries: 0 throws; the workflow may catch and continue.
        try {
          await ctx.step(
            "explode",
            () => {
              attempts += 1;
              throw new Error("expected");
            },
            { retries: 0 },
          );
        } catch (error) {
          const second = await ctx.step("after", () => "continued");
          return { caught: (error as Error).message, second };
        }
        return "unreachable";
      },
    });
    env.runtime.createRun({ workflow: "demo/durable-throw", id: "run_caught" });
    await env.runtime.drain();
    expect(attempts).toBe(1);
    const detail = env.runtime.getRunDetail("run_caught");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ caught: "expected", second: "continued" });
    expect(detail.operations.map((op) => [op.seq, op.status, op.error?.message])).toEqual([
      [0, "failed", "expected"],
      [1, "completed", undefined],
    ]);
    await env.runtime.close();
  });
});

describe("durable timers", () => {
  test("sleep suspends, resumes after the deadline and does not re-run earlier steps", async () => {
    const env = createTestRuntime();
    let prepareCalls = 0;
    let finishCalls = 0;
    env.runtime.register({
      name: "demo/timer",
      async handler(ctx) {
        const prepared = await ctx.step("prepare", () => {
          prepareCalls += 1;
          return "ready";
        });
        const wakeAt = await ctx.sleep(5000);
        const finished = await ctx.step("finish", () => {
          finishCalls += 1;
          return { prepared, wakeAt };
        });
        return finished;
      },
    });
    const start = env.clock.time;
    env.runtime.createRun({ workflow: "demo/timer", id: "run_timer" });
    await env.runtime.drain();
    expect(prepareCalls).toBe(1);
    expect(finishCalls).toBe(0);
    let detail = env.runtime.getRunDetail("run_timer");
    expect(detail.run.status).toBe("waiting");
    expect(detail.run.waitingFor).toEqual({ kind: "timer", dueAt: start + 5000, seq: 1 });
    expect(detail.operations.map((op) => [op.seq, op.kind, op.status, op.wakeAt])).toEqual([
      [0, "step", "completed", undefined],
      [1, "sleep", "running", start + 5000],
    ]);
    expect(detail.events.map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
      "step.started",
      "step.completed",
      "timer.scheduled",
      "run.suspended",
    ]);

    env.clock.advance(4999);
    await env.runtime.drain();
    expect(env.runtime.getRun("run_timer")?.status).toBe("waiting");
    expect(prepareCalls).toBe(1);
    expect(finishCalls).toBe(0);

    env.clock.advance(1);
    await env.runtime.drain();
    expect(prepareCalls).toBe(1);
    expect(finishCalls).toBe(1);
    detail = env.runtime.getRunDetail("run_timer");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ prepared: "ready", wakeAt: start + 5000 });
    expect(detail.operations[1].status).toBe("completed");
    expect(detail.operations[1].result).toBe(start + 5000);
    expect(detail.events.slice(-5).map((event) => event.type)).toEqual([
      "run.resumed",
      "timer.fired",
      "step.started",
      "step.completed",
      "run.completed",
    ]);
    expect(detail.events.map((event) => event.type)).toContain("timer.fired");
    expect(detail.events.filter((event) => event.type === "timer.scheduled")).toHaveLength(1);
    await env.runtime.close();
  });

  test("past or zero sleeps complete immediately without suspending", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/immediate-sleep",
      async handler(ctx) {
        const start = env.clock.time;
        const a = await ctx.sleep(0);
        const b = await ctx.sleep(new Date(start - 5000));
        return { a, b, start };
      },
    });
    env.runtime.createRun({ workflow: "demo/immediate-sleep", id: "run_immediate" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_immediate");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ a: env.clock.time, b: env.clock.time - 5000, start: env.clock.time });
    expect(detail.operations.map((op) => [op.kind, op.status])).toEqual([
      ["sleep", "completed"],
      ["sleep", "completed"],
    ]);
    expect(detail.events.some((event) => event.type === "run.suspended")).toBe(false);
    expect(detail.events.filter((event) => event.type === "timer.fired")).toHaveLength(2);
    await env.runtime.close();
  });

  test("invalid sleep arguments produce a clear error", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/bad-sleep",
      async handler(ctx) {
        const errors: string[] = [];
        try {
          await ctx.sleep(Number.NaN);
        } catch (error) {
          errors.push((error as DurflowError).code);
        }
        try {
          await ctx.sleep(new Date("invalid"));
        } catch (error) {
          errors.push((error as DurflowError).code);
        }
        try {
          await ctx.sleep("later" as any);
        } catch (error) {
          errors.push((error as DurflowError).code);
        }
        return errors;
      },
    });
    env.runtime.createRun({ workflow: "demo/bad-sleep", id: "run_bad_sleep" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_bad_sleep");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual(["invalid_sleep", "invalid_sleep", "invalid_sleep"]);
    await env.runtime.close();
  });
});

describe("durable signals", () => {
  test("blocks on a signal, wakes when delivered and records the handshake", async () => {
    const env = createTestRuntime();
    let beforeCalls = 0;
    let afterCalls = 0;
    env.runtime.register({
      name: "demo/approval",
      async handler(ctx) {
        await ctx.step("before", () => {
          beforeCalls += 1;
          return "prepared";
        });
        const decision = await ctx.signal<{ approved: boolean; approver?: string }>("approval", {
          description: "Approve deployment?",
        });
        const after = await ctx.step("after", () => {
          afterCalls += 1;
          return "executed";
        });
        return { decision, after };
      },
    });
    env.runtime.createRun({ workflow: "demo/approval", id: "run_approval" });
    await env.runtime.drain();
    expect(beforeCalls).toBe(1);
    expect(afterCalls).toBe(0);
    let detail = env.runtime.getRunDetail("run_approval");
    expect(detail.run.status).toBe("waiting");
    expect(detail.run.waitingFor).toEqual({
      kind: "signal",
      name: "approval",
      description: "Approve deployment?",
    });
    expect(detail.operations.map((op) => [op.seq, op.kind, op.name, op.status])).toEqual([
      [0, "step", "before", "completed"],
      [1, "signal", "approval", "running"],
    ]);
    expect(detail.events.map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
      "step.started",
      "step.completed",
      "signal.waiting",
      "run.suspended",
    ]);
    expect(detail.events.find((event) => event.type === "signal.waiting")?.data).toEqual({
      seq: 1,
      name: "approval",
      description: "Approve deployment?",
    });

    // Still waiting without a signal
    await env.runtime.drain();
    expect(env.runtime.getRun("run_approval")?.status).toBe("waiting");

    const sent = env.runtime.sendSignal("run_approval", "approval", { approved: true, approver: "tester" });
    expect(sent.signal).toMatchObject({ name: "approval", payload: { approved: true, approver: "tester" } });
    expect(sent.run.status).toBe("pending");
    expect(sent.run.waitingFor).toBeUndefined();

    await env.runtime.drain();
    expect(beforeCalls).toBe(1);
    expect(afterCalls).toBe(1);
    detail = env.runtime.getRunDetail("run_approval");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({
      decision: { approved: true, approver: "tester" },
      after: "executed",
    });
    expect(detail.signals).toHaveLength(1);
    expect(detail.signals[0].consumedSeq).toBe(1);
    expect(detail.signals[0].consumedAt).toBe(env.clock.time);
    expect(detail.operations[1].status).toBe("completed");
    expect(detail.operations[1].result).toEqual({ approved: true, approver: "tester" });
    expect(detail.events.slice(-6).map((event) => event.type)).toEqual([
      "signal.received",
      "run.resumed",
      "signal.consumed",
      "step.started",
      "step.completed",
      "run.completed",
    ]);
    await env.runtime.close();
  });

  test("a signal sent before the wait is queued and consumed immediately", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/pre-signal",
      async handler(ctx) {
        return ctx.signal("go");
      },
    });
    env.runtime.createRun({ workflow: "demo/pre-signal", id: "run_pre" });
    const sent = env.runtime.sendSignal("run_pre", "go", { fast: true });
    expect(sent.run.status).toBe("pending");
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_pre");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ fast: true });
    expect(detail.signals[0].consumedSeq).toBe(0);
    expect(detail.events.some((event) => event.type === "signal.waiting")).toBe(false);
    expect(detail.events.map((event) => event.type)).toEqual([
      "run.created",
      "signal.received",
      "run.started",
      "signal.consumed",
      "run.completed",
    ]);
    await env.runtime.close();
  });

  test("multiple named signals are consumed in workflow order and unrelated signals stay queued", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/two-signals",
      async handler(ctx) {
        const first = await ctx.signal("first");
        const second = await ctx.signal("second");
        return [first, second];
      },
    });
    env.runtime.createRun({ workflow: "demo/two-signals", id: "run_two" });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_two")?.waitingFor).toEqual({ kind: "signal", name: "first" });

    const unrelated = env.runtime.sendSignal("run_two", "unrelated", "ignored-for-now");
    expect(unrelated.run.status).toBe("waiting");
    expect(env.runtime.getRun("run_two")?.status).toBe("waiting");

    const secondFirst = env.runtime.sendSignal("run_two", "second", "two");
    expect(secondFirst.run.status).toBe("waiting");
    const firstSignal = env.runtime.sendSignal("run_two", "first", "one");
    expect(firstSignal.run.status).toBe("pending");

    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_two");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual(["one", "two"]);
    expect(detail.signals.map((signal) => [signal.name, signal.payload, signal.consumedSeq])).toEqual([
      ["unrelated", "ignored-for-now", undefined],
      ["second", "two", 1],
      ["first", "one", 0],
    ]);
    expect(detail.events.filter((event) => event.type === "signal.consumed").map((event) => (event.data as any).name)).toEqual([
      "first",
      "second",
    ]);
    await env.runtime.close();
  });

  test("sendSignal validates input and rejects terminal runs", async () => {
    const env = createTestRuntime();
    env.runtime.register({ name: "demo/quick", async handler() { return "ok"; } });
    env.runtime.createRun({ workflow: "demo/quick", id: "run_quick" });
    await env.runtime.drain();
    expect(() => env.runtime.sendSignal("missing", "x")).toThrow(RunNotFoundError);
    expect(() => env.runtime.sendSignal("run_quick", "x")).toThrow(RunConflictError);
    expect(() => env.runtime.sendSignal("run_quick", "")).toThrow(DurflowError);
    expect(() => env.runtime.sendSignal("run_quick", "x".repeat(129))).toThrow(/128/);
    env.runtime.register({ name: "demo/wait", async handler(ctx) { return ctx.signal("hold"); } });
    env.runtime.createRun({ workflow: "demo/wait", id: "run_wait" });
    expect(() => env.runtime.sendSignal("run_wait", "hold", 10n)).toThrow(/JSON serializable/);
    await env.runtime.close();
  });
});

describe("cancellation", () => {
  test("cancels pending runs immediately and ignores later drains", async () => {
    const env = createTestRuntime();
    let calls = 0;
    env.runtime.register({
      name: "demo/cancel-pending",
      async handler() {
        calls += 1;
        return "never";
      },
    });
    env.runtime.createRun({ workflow: "demo/cancel-pending", id: "run_p" });
    const result = env.runtime.cancel("run_p", "no longer needed");
    expect(result.immediate).toBe(true);
    expect(result.run.status).toBe("cancelled");
    expect(result.run.error?.name).toBe("CancelledError");
    expect(result.run.error?.message).toBe("no longer needed");
    expect(result.run.finishedAt).toBe(env.clock.time);
    await env.runtime.drain();
    expect(calls).toBe(0);
    const detail = env.runtime.getRunDetail("run_p");
    expect(detail.events.map((event) => event.type)).toEqual(["run.created", "run.cancelled"]);
    expect(detail.run.currentSeq).toBe(0);
    expect(() => env.runtime.cancel("run_p")).toThrow(RunConflictError);
    expect(() => env.runtime.cancel("missing")).toThrow(RunNotFoundError);
    await env.runtime.close();
  });

  test("cancels waiting timers and signals and rejects signals afterwards", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/cancel-wait",
      async handler(ctx) {
        await ctx.signal("approval");
        await ctx.sleep(1000);
        return "never";
      },
    });
    env.runtime.createRun({ workflow: "demo/cancel-wait", id: "run_wait" });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_wait")?.status).toBe("waiting");
    const cancelled = env.runtime.cancel("run_wait", "changed my mind");
    expect(cancelled.immediate).toBe(true);
    expect(cancelled.run.status).toBe("cancelled");
    expect(cancelled.run.waitingFor).toBeUndefined();
    expect(() => env.runtime.sendSignal("run_wait", "approval", { approved: true })).toThrow(RunConflictError);
    env.clock.advance(10_000);
    await env.runtime.drain();
    expect(env.runtime.getRun("run_wait")?.status).toBe("cancelled");
    expect(env.runtime.getRunDetail("run_wait").events.some((event) => event.type === "run.cancelled")).toBe(true);
    await env.runtime.close();
  });

  test("cancels a running workflow at the step boundary and aborts the active step", async () => {
    const env = createTestRuntime();
    const started = deferred();
    env.runtime.register({
      name: "demo/cancel-running",
      async handler(ctx) {
        return ctx.step("slow", ({ signal }) => {
          started.resolve();
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
          });
        });
      },
    });
    env.runtime.createRun({ workflow: "demo/cancel-running", id: "run_running" });
    const drainPromise = env.runtime.drain();
    await started.promise;
    const requested = env.runtime.cancel("run_running", "user abort");
    expect(requested.immediate).toBe(false);
    expect(requested.run.status).toBe("running");
    expect(requested.run.cancelRequested).toBe(true);
    await drainPromise;
    const detail = env.runtime.getRunDetail("run_running");
    expect(detail.run.status).toBe("cancelled");
    expect(detail.run.error?.name).toBe("CancelledError");
    expect(detail.run.error?.message).toBe("user abort");
    expect(detail.run.leaseOwner).toBeUndefined();
    expect(detail.events.map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
      "step.started",
      "cancel.requested",
      "run.cancelled",
    ]);
    expect(env.runtime.getStats().active).toBe(0);
    await env.runtime.close();
  });

  test("workflows can observe cancellation via ctx.cancelled and cannot swallow it into completion", async () => {
    const env = createTestRuntime();
    const gate = deferred();
    let observedByWorkflow = false;
    env.runtime.register({
      name: "demo/observe-cancel",
      async handler(ctx) {
        try {
          await ctx.step("wait-a-bit", async ({ signal }) => {
            gate.resolve();
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(resolve, 50);
              signal.addEventListener("abort", () => {
                clearTimeout(timer);
                reject(signal.reason ?? new Error("aborted"));
              });
            });
          });
        } catch (error) {
          observedByWorkflow = ctx.cancelled;
          if (!observedByWorkflow) throw error;
          return "swallowed cancellation";
        }
        return "unexpected";
      },
    });
    env.runtime.createRun({ workflow: "demo/observe-cancel", id: "run_obs" });
    const drainPromise = env.runtime.drain();
    await gate.promise;
    env.runtime.cancel("run_obs");
    await drainPromise;
    expect(observedByWorkflow).toBe(true);
    const detail = env.runtime.getRunDetail("run_obs");
    expect(detail.run.status).toBe("cancelled");
    expect(detail.run.output).toBeUndefined();
    await env.runtime.close();
  });
});

describe("workflow errors and output serialization", () => {
  test("workflow exceptions fail the run with serialized details", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/throws",
      async handler(ctx) {
        await ctx.step("ok", () => 1);
        throw new Error("boom");
      },
    });
    env.runtime.register({
      name: "demo/throws-string",
      async handler() {
        throw "raw string failure";
      },
    });
    env.runtime.createRun({ workflow: "demo/throws", id: "run_throw" });
    env.runtime.createRun({ workflow: "demo/throws-string", id: "run_throw_str" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_throw");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.name).toBe("Error");
    expect(detail.run.error?.message).toBe("boom");
    expect(typeof detail.run.error?.stack).toBe("string");
    expect(detail.run.error?.stack).toContain("boom");
    expect(detail.run.output).toBeUndefined();
    expect(detail.events.map((event) => event.type).at(-1)).toBe("run.failed");
    const str = env.runtime.getRunDetail("run_throw_str");
    expect(str.run.status).toBe("failed");
    expect(str.run.error?.message).toBe("raw string failure");
    await env.runtime.close();
  });

  test("non-serializable workflow output fails the run cleanly", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/circular-output",
      async handler() {
        const value: any = { ok: true };
        value.self = value;
        return value;
      },
    });
    env.runtime.createRun({ workflow: "demo/circular-output", id: "run_circular" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_circular");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.code).toBe("serialization_error");
    expect(detail.run.error?.message).toContain("Workflow output is not JSON serializable");
    expect(detail.events.map((event) => event.type)).toEqual(["run.created", "run.started", "run.failed"]);
    await env.runtime.close();
  });
});

describe("events, logging and subscriptions", () => {
  test("ctx.log entries are deduplicated across replay", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/logs",
      async handler(ctx) {
        ctx.log("before sleep", { phase: 1 });
        await ctx.step("setup", () => "done");
        await ctx.sleep(1000);
        ctx.log("after sleep", { phase: 2 });
        return "finished";
      },
    });
    env.runtime.createRun({ workflow: "demo/logs", id: "run_logs" });
    await env.runtime.drain();
    expect(env.runtime.getRunDetail("run_logs").events.filter((event) => event.type === "log")).toHaveLength(1);
    env.clock.advance(1000);
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_logs");
    expect(detail.run.status).toBe("completed");
    const logs = detail.events.filter((event) => event.type === "log");
    expect(logs).toHaveLength(2);
    expect(logs.map((event) => event.data)).toEqual([
      { message: "before sleep", data: { phase: 1 } },
      { message: "after sleep", data: { phase: 2 } },
    ]);
    await env.runtime.close();
  });

  test("subscribers receive live events and can unsubscribe", async () => {
    const env = createTestRuntime();
    env.runtime.register({ name: "demo/events", async handler(ctx) { return ctx.step("x", () => 1); } });
    const received: EventRecord[] = [];
    const unsubscribe = env.runtime.subscribe((event) => received.push(event));
    env.runtime.createRun({ workflow: "demo/events", id: "run_events" });
    await env.runtime.drain();
    expect(received.map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
      "step.started",
      "step.completed",
      "run.completed",
    ]);
    const count = received.length;
    unsubscribe();
    env.runtime.createRun({ workflow: "demo/events", id: "run_events_2" });
    await env.runtime.drain();
    expect(received).toHaveLength(count);

    // A throwing subscriber must not break execution.
    env.runtime.subscribe(() => {
      throw new Error("listener failure");
    });
    env.runtime.createRun({ workflow: "demo/events", id: "run_events_3" });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_events_3")?.status).toBe("completed");
    await env.runtime.close();
  });
});

describe("background worker lifecycle", () => {
  test("start processes runs in the background and stop drains in-flight work", async () => {
    const env = createTestRuntime({ pollIntervalMs: 10 });
    env.runtime.register({
      name: "demo/background",
      async handler(ctx) {
        return ctx.step("wait", async () => {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return "background-done";
        });
      },
    });
    env.runtime.start();
    const run = env.runtime.createRun({ workflow: "demo/background", id: "run_bg" });
    expect(run.status).toBe("pending");
    await waitFor(() => env.runtime.getRun("run_bg")?.status === "running", { timeoutMs: 1000 });
    await env.runtime.stop();
    const detail = env.runtime.getRunDetail("run_bg");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toBe("background-done");

    // After stop, new runs stay pending (no background processing).
    env.runtime.createRun({ workflow: "demo/background", id: "run_after_stop" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(env.runtime.getRun("run_after_stop")?.status).toBe("pending");
    await env.runtime.close();
  });

  test("heartbeat renews the lease while a long step runs so another worker cannot steal it", async () => {
    const envA = createTestRuntime({ leaseMs: 150, pollIntervalMs: 15, instanceId: "worker-a" });
    const gate = deferred();
    let stepCalls = 0;
    envA.runtime.register({
      name: "demo/heartbeat",
      async handler(ctx) {
        return ctx.step("long", async () => {
          stepCalls += 1;
          await gate.promise;
          return "long-done";
        });
      },
    });
    envA.runtime.start();
    envA.runtime.createRun({ workflow: "demo/heartbeat", id: "run_long" });
    await waitFor(() => stepCalls === 1, { timeoutMs: 1000 });

    // A second worker sharing the database must not claim the run while the lease is being renewed.
    const runtimeB = new (envA.runtime.constructor as any)({
      storePath: envA.dbPath,
      host: envA.host,
      clock: envA.clock.now,
      pollIntervalMs: 15,
      leaseMs: 150,
      instanceId: "worker-b",
    });
    runtimeB.register(envA.runtime.getWorkflow("demo/heartbeat"));
    await new Promise((resolve) => setTimeout(resolve, 320));
    await runtimeB.drain();
    expect(stepCalls).toBe(1);
    expect(runtimeB.getRun("run_long")?.status).toBe("running");
    expect(runtimeB.getStats().counts.completed).toBe(0);

    gate.resolve();
    await waitFor(() => envA.runtime.getRun("run_long")?.status === "completed", { timeoutMs: 2000 });
    expect(stepCalls).toBe(1);
    expect(envA.runtime.getRunDetail("run_long").run.output).toBe("long-done");
    await runtimeB.close();
    await envA.runtime.close();
  });

  test("stop({abort:true}) releases in-flight runs as pending for another worker to resume", async () => {
    const envA = createTestRuntime({ leaseMs: 60_000, pollIntervalMs: 15, instanceId: "worker-a" });
    const started = deferred();
    envA.runtime.register({
      name: "demo/abort-resume",
      async handler(ctx) {
        return ctx.step("work", ({ signal }) => {
          started.resolve();
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
          });
        });
      },
    });
    envA.runtime.start();
    envA.runtime.createRun({ workflow: "demo/abort-resume", id: "run_abort" });
    await started.promise;
    await envA.runtime.stop({ abort: true });

    const released = envA.runtime.getRunDetail("run_abort");
    expect(released.run.status).toBe("pending");
    expect(released.run.error).toBeUndefined();
    expect(released.run.output).toBeUndefined();
    expect(released.run.leaseOwner).toBeUndefined();
    expect(released.operations[0]).toMatchObject({ kind: "step", name: "work", status: "running", attempts: 1 });
    expect(released.events.map((event) => event.type)).toContain("run.released");

    const runtimeB = new (envA.runtime.constructor as any)({
      storePath: envA.dbPath,
      host: envA.host,
      clock: envA.clock.now,
      pollIntervalMs: 15,
      leaseMs: 60_000,
      instanceId: "worker-b",
    });
    runtimeB.register({
      name: "demo/abort-resume",
      async handler(ctx: any) {
        return ctx.step("work", ({ attempt }: any) => ({ ok: true, attempt }));
      },
    });
    await runtimeB.drain();
    const resumed = runtimeB.getRunDetail("run_abort");
    expect(resumed.run.status).toBe("completed");
    expect(resumed.run.output).toEqual({ ok: true, attempt: 2 });
    expect(resumed.operations[0]).toMatchObject({ status: "completed", attempts: 2 });
    expect(resumed.events.some((event: any) => event.type === "run.resumed")).toBe(true);
    await runtimeB.close();
    await envA.runtime.close();
  });

  test("start is idempotent and close rejects further draining", async () => {
    const env = createTestRuntime();
    env.runtime.register({ name: "demo/noop", async handler() { return 1; } });
    env.runtime.start();
    env.runtime.start();
    await env.runtime.close();
    await env.runtime.close();
    await expect(env.runtime.drain()).rejects.toThrow(/closed/i);
    expect(() => env.runtime.start()).toThrow(/closed/i);
  });
});
