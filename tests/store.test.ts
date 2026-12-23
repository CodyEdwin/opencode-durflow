import { describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DurflowStore } from "../src/core/store.js";
import type { OperationRecord, RunRecord } from "../src/core/types.js";
import { tempDir } from "./helpers.js";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "run_1",
    workflow: "demo/echo",
    input: { message: "hi" },
    status: "pending",
    cancelRequested: false,
    currentSeq: 0,
    metadata: { source: "test" },
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeOp(overrides: Partial<OperationRecord> = {}): OperationRecord {
  return {
    runId: "run_1",
    seq: 0,
    kind: "step",
    name: "first",
    status: "completed",
    attempts: 1,
    result: { ok: true },
    createdAt: 1000,
    updatedAt: 1000,
    startedAt: 1000,
    completedAt: 1000,
    ...overrides,
  };
}

describe("DurflowStore migrations and lifecycle", () => {
  test("creates schema, persists across reopen and supports file paths", () => {
    const dir = tempDir();
    const path = join(dir, "nested", "state", "durflow.db");
    let store = new DurflowStore(path);
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).isFile()).toBe(true);
    store.createRun(makeRun());
    store.close();

    store = new DurflowStore(path);
    const run = store.getRun("run_1");
    expect(run?.workflow).toBe("demo/echo");
    expect(run?.input).toEqual({ message: "hi" });
    expect(run?.metadata).toEqual({ source: "test" });
    store.close();
    // close is idempotent
    store.close();
  });

  test("transactions commit, roll back and support nested savepoints", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun({ id: "run_tx" }));
    expect(() =>
      store.transaction(() => {
        store.updateRun("run_tx", { status: "running" });
        store.addEvent("run_tx", "x", { a: 1 });
        store.updateRun("run_tx", { status: "waiting" });
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(store.getRun("run_tx")?.status).toBe("pending");
    expect(store.listEvents("run_tx")).toHaveLength(0);

    store.transaction(() => {
      store.updateRun("run_tx", { status: "running" });
      try {
        store.transaction(() => {
          store.updateRun("run_tx", { status: "completed" });
          throw new Error("inner");
        });
      } catch {
        // inner rolled back only
      }
      store.updateRun("run_tx", { currentSeq: 2 });
    });
    expect(store.getRun("run_tx")?.status).toBe("running");
    expect(store.getRun("run_tx")?.currentSeq).toBe(2);
    store.close();
  });

  test("rejects duplicate run ids via primary key", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun());
    expect(() => store.createRun(makeRun())).toThrow();
    store.close();
  });
});

describe("runs repository", () => {
  test("round-trips all fields and supports clearing fields", () => {
    const store = new DurflowStore(":memory:");
    const run = makeRun({
      id: "run_full",
      status: "waiting",
      waitingFor: { kind: "signal", name: "approval", description: "Ship it?" },
      output: undefined,
      cancelRequested: true,
      currentSeq: 3,
      leaseOwner: "worker-a",
      leaseExpiresAt: 5000,
      startedAt: 1100,
      finishedAt: undefined,
    });
    store.createRun(run);
    const loaded = store.getRun("run_full")!;
    expect(loaded).toEqual(run);

    store.updateRun("run_full", {
      status: "completed",
      output: { ok: true, n: 2 },
      waitingFor: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: 2000,
      updatedAt: 2000,
      error: null,
    });
    const updated = store.getRun("run_full")!;
    expect(updated.status).toBe("completed");
    expect(updated.output).toEqual({ ok: true, n: 2 });
    expect(updated.waitingFor).toBeUndefined();
    expect(updated.leaseOwner).toBeUndefined();
    expect(updated.leaseExpiresAt).toBeUndefined();
    expect(updated.finishedAt).toBe(2000);
    expect(updated.error).toBeUndefined();

    store.updateRun("run_full", { error: { name: "E", message: "bad" } });
    expect(store.getRun("run_full")?.error).toEqual({ name: "E", message: "bad" });
    store.updateRun("run_full", { metadata: null });
    expect(store.getRun("run_full")?.metadata).toBeUndefined();
    store.close();
  });

  test("stores falsy output values correctly (null, 0, false, empty string)", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun({ id: "r", output: null }));
    expect(store.getRun("r")?.output).toBeNull();
    for (const value of [0, false, "", [], { a: null }]) {
      store.updateRun("r", { output: value });
      expect(store.getRun("r")?.output).toEqual(value);
    }
    store.updateRun("r", { output: undefined });
    expect(store.getRun("r")?.output).toBeUndefined();
    store.close();
  });

  test("listRuns filters by status, workflow, search, limit and offset", () => {
    const store = new DurflowStore(":memory:");
    const runs: RunRecord[] = [
      makeRun({ id: "run_a", workflow: "alpha", status: "pending", input: { q: "needle" }, createdAt: 1, updatedAt: 10 }),
      makeRun({ id: "run_b", workflow: "beta", status: "running", input: { q: "other" }, createdAt: 2, updatedAt: 30 }),
      makeRun({ id: "run_c", workflow: "alpha", status: "completed", input: { q: "needle" }, createdAt: 3, updatedAt: 20 }),
      makeRun({ id: "run_d", workflow: "gamma", status: "waiting", input: { q: "100%_real" }, createdAt: 4, updatedAt: 40 }),
    ];
    for (const run of runs) store.createRun(run);

    expect(store.listRuns().map((run) => run.id)).toEqual(["run_d", "run_b", "run_c", "run_a"]);
    expect(store.listRuns({ status: "running" }).map((run) => run.id)).toEqual(["run_b"]);
    expect(store.listRuns({ status: ["pending", "waiting"] }).map((run) => run.id)).toEqual(["run_d", "run_a"]);
    expect(store.listRuns({ workflow: "alpha" }).map((run) => run.id)).toEqual(["run_c", "run_a"]);
    expect(store.listRuns({ search: "needle" }).map((run) => run.id)).toEqual(["run_c", "run_a"]);
    expect(store.listRuns({ search: "beta" }).map((run) => run.id)).toEqual(["run_b"]);
    expect(store.listRuns({ search: "run_b" }).map((run) => run.id)).toEqual(["run_b"]);
    // LIKE wildcards in search are escaped
    expect(store.listRuns({ search: "100%_" }).map((run) => run.id)).toEqual(["run_d"]);
    expect(store.listRuns({ search: "%" }).map((run) => run.id)).toEqual(["run_d"]);
    expect(store.listRuns({ limit: 2, offset: 1 }).map((run) => run.id)).toEqual(["run_b", "run_c"]);
    expect(store.countRuns()).toBe(4);
    expect(store.countRuns({ workflow: "alpha" })).toBe(2);
    expect(store.listRuns({ status: "failed" })).toEqual([]);
    store.close();
  });

  test("counts groups by status and totals", () => {
    const store = new DurflowStore(":memory:");
    const statuses = ["pending", "running", "waiting", "completed", "failed", "cancelled", "completed"] as const;
    statuses.forEach((status, index) => store.createRun(makeRun({ id: `run_${index}`, status })));
    expect(store.counts()).toEqual({
      total: 7,
      pending: 1,
      running: 1,
      waiting: 1,
      completed: 2,
      failed: 1,
      cancelled: 1,
    });
    store.close();
  });
});

describe("claiming, leases and timers", () => {
  test("claimRuns classifies started, resumed and reclaimed runs and respects leases", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun({ id: "run_pending", status: "pending", createdAt: 1 }));
    store.createRun(
      makeRun({ id: "run_resumed", status: "pending", createdAt: 2, startedAt: 50, currentSeq: 2 }),
    );
    store.createRun(
      makeRun({
        id: "run_expired",
        status: "running",
        createdAt: 3,
        startedAt: 60,
        leaseOwner: "dead",
        leaseExpiresAt: 90,
      }),
    );
    store.createRun(
      makeRun({
        id: "run_active",
        status: "running",
        createdAt: 4,
        startedAt: 70,
        leaseOwner: "alive",
        leaseExpiresAt: 200,
      }),
    );
    store.createRun(makeRun({ id: "run_waiting", status: "waiting", createdAt: 5, waitingFor: { kind: "signal", name: "x" } }));
    store.createRun(makeRun({ id: "run_done", status: "completed", createdAt: 6 }));

    const claimed = store.claimRuns({ owner: "worker-1", now: 100, leaseMs: 50, limit: 10 });
    expect(claimed.map((item) => [item.run.id, item.recovery])).toEqual([
      ["run_pending", "started"],
      ["run_resumed", "resumed"],
      ["run_expired", "reclaimed"],
    ]);
    for (const item of claimed) {
      expect(item.run.status).toBe("running");
      expect(item.run.leaseOwner).toBe("worker-1");
      expect(item.run.leaseExpiresAt).toBe(150);
      expect(item.run.updatedAt).toBe(100);
    }
    expect(store.getRun("run_pending")?.startedAt).toBe(100);
    expect(store.getRun("run_resumed")?.startedAt).toBe(50);
    expect(store.getRun("run_expired")?.startedAt).toBe(60);
    expect(store.getRun("run_active")?.leaseOwner).toBe("alive");
    expect(store.getRun("run_waiting")?.status).toBe("waiting");
    expect(store.getRun("run_done")?.status).toBe("completed");

    // Limit + ordering by created_at
    store.createRun(makeRun({ id: "run_p2", status: "pending", createdAt: 0 }));
    const limited = store.claimRuns({ owner: "worker-2", now: 100, leaseMs: 50, limit: 1 });
    expect(limited.map((item) => item.run.id)).toEqual(["run_p2"]);
    // The remaining expired lease cannot be claimed before the new lease expires.
    expect(store.claimRuns({ owner: "worker-2", now: 149, leaseMs: 50, limit: 10 }).map((i) => i.run.id)).toEqual([]);
    // At expiry it is reclaimed.
    const reclaimed = store.claimRuns({ owner: "worker-2", now: 150, leaseMs: 50, limit: 10 });
    expect(reclaimed.map((item) => item.recovery)).toContain("reclaimed");
    store.close();
  });

  test("renewLease extends ownership and reports cancellation", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun({ id: "run_l", status: "running", leaseOwner: "w1", leaseExpiresAt: 100, startedAt: 10 }));
    const ok = store.renewLease("run_l", "w1", 50, 200);
    expect(ok.renewed).toBe(true);
    expect(ok.cancelRequested).toBe(false);
    expect(store.getRun("run_l")?.leaseExpiresAt).toBe(250);

    expect(store.renewLease("run_l", "other", 60, 200).renewed).toBe(false);
    store.updateRun("run_l", { cancelRequested: true });
    const cancelled = store.renewLease("run_l", "w1", 70, 200);
    expect(cancelled.renewed).toBe(true);
    expect(cancelled.cancelRequested).toBe(true);
    store.updateRun("run_l", { status: "waiting" });
    expect(store.renewLease("run_l", "w1", 80, 200).renewed).toBe(false);
    store.close();
  });

  test("wakeDueTimers moves only due timer waits to pending", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(
      makeRun({ id: "run_due", status: "waiting", waitingFor: { kind: "timer", dueAt: 100, seq: 1 } }),
    );
    store.createRun(
      makeRun({ id: "run_future", status: "waiting", waitingFor: { kind: "timer", dueAt: 500, seq: 2 } }),
    );
    store.createRun(makeRun({ id: "run_signal", status: "waiting", waitingFor: { kind: "signal", name: "approval" } }));
    store.createRun(makeRun({ id: "run_running", status: "running" }));

    expect(store.wakeDueTimers(99)).toEqual([]);
    expect(store.wakeDueTimers(100)).toEqual(["run_due"]);
    expect(store.getRun("run_due")?.status).toBe("pending");
    expect(store.getRun("run_due")?.waitingFor).toBeUndefined();
    expect(store.getRun("run_future")?.status).toBe("waiting");
    expect(store.wakeDueTimers(499)).toEqual([]);
    expect(store.wakeDueTimers(500)).toEqual(["run_future"]);
    expect(store.getRun("run_signal")?.status).toBe("waiting");
    expect(store.getRun("run_running")?.status).toBe("running");
    store.close();
  });
});

describe("operations repository", () => {
  test("round-trips operation states, results (including undefined/null), progress, errors and wake times", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun());
    store.insertOp(makeOp({ seq: 0, result: undefined }));
    store.insertOp(
      makeOp({
        seq: 1,
        kind: "agent",
        name: "agent",
        status: "running",
        attempts: 2,
        progress: { sessionID: "ses_1", nested: { ok: true } },
        result: undefined,
        completedAt: undefined,
      }),
    );
    store.insertOp(
      makeOp({
        seq: 2,
        kind: "sleep",
        name: "sleep",
        status: "running",
        wakeAt: 5000,
        result: undefined,
        completedAt: undefined,
      }),
    );
    store.insertOp(
      makeOp({
        seq: 3,
        result: null,
        error: { name: "Boom", message: "failed", code: "x" },
        status: "failed",
      }),
    );
    const ops = store.listOps("run_1");
    expect(ops.map((op) => op.seq)).toEqual([0, 1, 2, 3]);
    // undefined result history decodes as undefined
    expect(ops[0].result).toBeUndefined();
    // null result distinguishes from undefined via property presence in DB roundtrip? Both decode undefined/null:
    expect(ops[3].result).toBeNull();
    expect(ops[1].progress).toEqual({ sessionID: "ses_1", nested: { ok: true } });
    expect(ops[1].error).toBeUndefined();
    expect(ops[2].wakeAt).toBe(5000);
    expect(ops[3].error).toEqual({ name: "Boom", message: "failed", code: "x" });

    const updated = store.updateOp("run_1", 1, {
      status: "completed",
      result: { text: "done" },
      error: null,
      progress: { sessionID: "ses_1", promptSent: true },
      completedAt: 2000,
      updatedAt: 2000,
    });
    expect(updated).toMatchObject({
      status: "completed",
      result: { text: "done" },
      completedAt: 2000,
    });
    expect(updated?.progress).toEqual({ sessionID: "ses_1", promptSent: true });
    expect(store.getOp("run_1", 1)?.result).toEqual({ text: "done" });
    expect(store.getOp("run_1", 99)).toBeUndefined();
    expect(store.updateOp("run_1", 99, { status: "completed" })).toBeUndefined();
    store.close();
  });
});

describe("signals and events repositories", () => {
  test("signals queue in order and are consumed one at a time per name", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun());
    const s1 = store.addSignal("run_1", "approval", { approved: false }, 10);
    store.addSignal("run_1", "approval", { approved: true }, 11);
    store.addSignal("run_1", "other", "x", 12);
    expect(s1).toMatchObject({ id: 1, name: "approval", payload: { approved: false }, createdAt: 10 });
    expect(store.hasUnconsumedSignal("run_1", "approval")).toBe(true);
    expect(store.hasUnconsumedSignal("run_1", "missing")).toBe(false);

    const first = store.consumeNextSignal("run_1", "approval", 4, 20);
    expect(first).toMatchObject({ id: 1, consumedSeq: 4, consumedAt: 20 });
    const second = store.consumeNextSignal("run_1", "approval", 5, 21);
    expect(second).toMatchObject({ id: 2, consumedSeq: 5, consumedAt: 21 });
    expect(store.consumeNextSignal("run_1", "approval", 6, 22)).toBeUndefined();
    expect(store.hasUnconsumedSignal("run_1", "approval")).toBe(false);
    expect(store.consumeNextSignal("run_1", "other", 7, 23)?.payload).toBe("x");
    const all = store.listSignals("run_1");
    expect(all.map((signal) => [signal.id, signal.name, signal.consumedSeq])).toEqual([
      [1, "approval", 4],
      [2, "approval", 5],
      [3, "other", 7],
    ]);
    expect(store.listSignals("missing")).toEqual([]);
    store.close();
  });

  test("events append in order, dedupe by key and support afterId paging", () => {
    const store = new DurflowStore(":memory:");
    store.createRun(makeRun());
    const e1 = store.addEvent("run_1", "run.created", { a: 1 }, { createdAt: 10 });
    const e2 = store.addEvent("run_1", "log", { message: "hello" }, { key: "log:0", createdAt: 11 });
    const duplicate = store.addEvent("run_1", "log", { message: "dup" }, { key: "log:0", createdAt: 12 });
    const e3 = store.addEvent("run_1", "run.completed", undefined, { key: "run.finished", createdAt: 13 });
    expect(duplicate).toBeUndefined();
    expect([e1?.id, e2?.id]).toEqual([1, 2]);
    expect(e3?.id).toBeGreaterThan(e2!.id);
    expect(e1?.data).toEqual({ a: 1 });
    expect(e3?.data).toBeUndefined();

    expect(store.listEvents("run_1").map((event) => event.type)).toEqual(["run.created", "log", "run.completed"]);
    expect(store.listEvents("run_1", { afterId: 1 }).map((event) => event.id)).toEqual([2, e3!.id]);
    expect(store.listEvents("run_1", { limit: 1 }).map((event) => event.id)).toEqual([1]);
    expect(store.listEvents("missing")).toEqual([]);
    store.createRun(makeRun({ id: "run_2" }));
    // Dedupe keys are scoped per run
    const other = store.addEvent("run_2", "log", { message: "other" }, { key: "log:0", createdAt: 14 });
    expect(other?.id).toBeGreaterThan(e3!.id);
    store.close();
  });
});
