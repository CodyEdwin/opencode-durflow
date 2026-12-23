import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DurflowStore } from "../src/core/store.js";
import { createOpenCodeHost } from "../src/host/opencode.js";
import {
  formatTranscriptText,
  normalizeTranscript,
  type AgentTranscript,
  type TranscriptToolPart,
} from "../src/host/transcript.js";
import { createTestRuntime, tempDir, waitFor } from "./helpers.js";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sampleContext(): any[] {
  return [
    {
      id: "msg_u1",
      type: "user",
      time: { created: 1_700_000_000_000 },
      text: "Write hello.txt and reply DONE",
    },
    {
      id: "msg_a1",
      type: "assistant",
      time: { created: 1_700_000_000_500, firstToken: 1_700_000_001_000, streamed: 1_700_000_002_000, completed: 1_700_000_002_500 },
      agent: "general",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "default" },
      finish: "tool-calls",
      cost: 0.0012,
      tokens: { input: 1200, output: 80, reasoning: 30, cache: { read: 400, write: 10 } },
      content: [
        { type: "reasoning", text: "I should write the file.", time: { created: 1_700_000_001_000, completed: 1_700_000_001_800 } },
        {
          type: "tool",
          id: "call_1",
          name: "write",
          executed: false,
          time: { created: 1_700_000_001_900, ran: 1_700_000_002_000, completed: 1_700_000_002_400 },
          state: {
            status: "completed",
            input: { path: "/tmp/proj/hello.txt", content: "hello world" },
            content: [{ type: "text", text: "Created file successfully: hello.txt" }],
            metadata: { title: "Write hello" },
          },
        },
      ],
    },
    {
      id: "msg_a2",
      type: "assistant",
      time: { created: 1_700_000_003_000, completed: 1_700_000_003_400 },
      agent: "general",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
      finish: "stop",
      tokens: { input: 500, output: 5, reasoning: 2 },
      content: [
        { type: "reasoning", text: "Done. Reply." },
        { type: "text", text: "DONE" },
      ],
    },
    { id: "msg_idle", type: "idle", time: { created: 1_700_000_003_500 } },
    { id: "msg_sw", type: "agent-switched", agent: "build", time: { created: 1_700_000_003_600 } },
    { id: "msg_syn", type: "synthetic", text: "You have a new message.", description: "inbox", time: { created: 1_700_000_003_700 } },
  ];
}

describe("normalizeTranscript", () => {
  test("normalizes user, reasoning, text, tools, token/cost and synthetic entries", () => {
    const transcript = normalizeTranscript(sampleContext(), "ses_1", { now: 1_700_000_004_000 });
    expect(transcript.sessionID).toBe("ses_1");
    expect(transcript.status).toBe("idle");
    expect(transcript.updatedAt).toBe(1_700_000_004_000);
    expect(transcript.truncated).toBe(false);
    expect(transcript.totalMessages).toBe(4);
    expect(transcript.messages.map((m) => [m.id, m.role])).toEqual([
      ["msg_u1", "user"],
      ["msg_a1", "assistant"],
      ["msg_a2", "assistant"],
      ["msg_syn", "synthetic"],
    ]);
    expect(transcript.messages[0].parts).toEqual([{ type: "text", text: "Write hello.txt and reply DONE" }]);

    const a1 = transcript.messages[1];
    expect(a1).toMatchObject({
      agent: "general",
      model: "opencode-go/deepseek-v4.1-flash#default",
      finish: "tool-calls",
      cost: 0.0012,
      createdAt: 1_700_000_000_500,
      firstTokenAt: 1_700_000_001_000,
      streamedAt: 1_700_000_002_000,
      completedAt: 1_700_000_002_500,
      tokens: { input: 1200, output: 80, reasoning: 30, cacheRead: 400, cacheWrite: 10 },
    });
    expect(a1.parts[0]).toEqual({
      type: "reasoning",
      text: "I should write the file.",
      createdAt: 1_700_000_001_000,
      completedAt: 1_700_000_001_800,
    });
    const tool = a1.parts[1] as TranscriptToolPart;
    expect(tool).toMatchObject({
      type: "tool",
      id: "call_1",
      name: "write",
      status: "completed",
      input: { path: "/tmp/proj/hello.txt", content: "hello world" },
      output: "Created file successfully: hello.txt",
      title: "Write hello",
      startedAt: 1_700_000_001_900,
      ranAt: 1_700_000_002_000,
      completedAt: 1_700_000_002_400,
      durationMs: 500,
    });

    const a2 = transcript.messages[2];
    expect(a2.model).toBe("opencode-go/deepseek-v4.1-flash");
    expect(a2.parts).toEqual([
      { type: "reasoning", text: "Done. Reply." },
      { type: "text", text: "DONE" },
    ]);
    expect(transcript.messages[3]).toMatchObject({ role: "synthetic", label: "inbox", rawType: "synthetic" });
  });

  test("handles streaming/running/error tools, tool errors and assistant errors", () => {
    const streamed: AgentTranscript = normalizeTranscript(
      [
        {
          type: "assistant",
          id: "msg_s",
          time: { created: 1000 },
          agent: "general",
          content: [
            { type: "reasoning", text: "Thinking live…" },
            { type: "text", text: "Partial answer" },
            { type: "tool", id: "c1", name: "bash", state: { status: "streaming", input: '{"command":"ls -' } },
          ],
        },
      ],
      "ses_stream",
      { active: true },
    );
    expect(streamed.status).toBe("running");
    expect(streamed.messages[0].completedAt).toBeUndefined();
    expect(streamed.messages[0].parts[2]).toMatchObject({ type: "tool", name: "bash", status: "streaming", input: '{"command":"ls -' });

    const running = normalizeTranscript(
      [
        {
          type: "assistant",
          id: "msg_r",
          content: [
            { type: "tool", id: "c2", name: "shell", state: { status: "running", input: { command: "bun test" }, metadata: { title: "Run tests" } } },
            { type: "tool", id: "c3", name: "read", state: { status: "error", input: { path: "x" }, error: { name: "ToolError", message: "ENOENT" } } },
            { type: "tool", id: "c4", name: "fetch", state: { status: "error", input: {}, error: "plain error" } },
          ],
        },
        {
          type: "assistant",
          id: "msg_err",
          time: { created: 2000, completed: 3000 },
          finish: "error",
          error: { name: "ProviderError", message: "rate limited", code: "429" },
          content: [],
        },
      ],
      "ses_run",
    );
    expect(running.status).toBe("error"); // completed error assistant dominates
    const parts = running.messages[0].parts as TranscriptToolPart[];
    expect(parts[0]).toMatchObject({ name: "shell", status: "running", title: "Run tests", input: { command: "bun test" } });
    expect(parts[1]).toMatchObject({ name: "read", status: "error", error: "ToolError: ENOENT" });
    expect(parts[2]).toMatchObject({ name: "fetch", status: "error", error: "plain error" });
    expect(running.messages[1]).toMatchObject({ finish: "error", error: "ProviderError: rate limited [429]" });
    expect(running.messages[1].parts).toEqual([]);

    // A user-only transcript (prompt sent, model thinking) is running when active is unknown.
    expect(normalizeTranscript([{ type: "user", id: "u", text: "hello" }], "ses_u").status).toBe("running");
    expect(normalizeTranscript([{ type: "user", id: "u", text: "hello" }], "ses_u", { active: false }).status).toBe("idle");
    // Last assistant incomplete without finish is running.
    expect(normalizeTranscript([{ type: "assistant", id: "a", content: [{ type: "text", text: "hi" }] }], "ses_a").status).toBe("running");
    // Compaction / system text is included, idle and switch events are dropped.
    const extra = normalizeTranscript(
      [
        { type: "system", id: "s", text: "System note", description: "sys" },
        { type: "compaction", id: "cmp", summary: "Compacted summary" },
        { type: "something-else", id: "x" },
      ],
      "ses_extra",
      { active: false },
    );
    // System instruction dumps (e.g. lifecycle context updates) and unknown entries are hidden.
    expect(extra.messages.map((m) => [m.role, m.label, m.parts[0]])).toEqual([
      ["system", "Compaction", { type: "text", text: "Compacted summary" }],
    ]);
  });

  test("caps long parts/inputs/outputs and truncates to the latest messages/char budget", () => {
    const huge = "x".repeat(5000);
    const transcript = normalizeTranscript(
      [
        { type: "user", id: "u1", text: "first" },
        {
          type: "assistant",
          id: "a1",
          content: [
            { type: "text", text: huge },
            {
              type: "tool",
              id: "t1",
              name: "write",
              state: { status: "completed", input: { content: huge, path: "a" }, content: [{ type: "text", text: huge }] },
            },
          ],
        },
      ],
      "ses_cap",
      { maxPartChars: 400 },
    );
    const textPart: any = transcript.messages[1].parts[0];
    expect(textPart.truncated).toBe(true);
    expect(textPart.text.length).toBeLessThan(500);
    expect(textPart.text).toContain("[truncated");
    const tool = transcript.messages[1].parts[1] as TranscriptToolPart;
    expect((tool.input as any).content).toContain("[truncated");
    expect(tool.output).toContain("[truncated");
    expect(tool.outputTruncated).toBe(true);

    const truncated = normalizeTranscript(sampleContext(), "ses_cap2", { maxMessages: 2 });
    expect(truncated.messages.map((m) => m.id)).toEqual(["msg_a2", "msg_syn"]);
    expect(truncated.totalMessages).toBe(4);
    expect(truncated.truncated).toBe(true);

    const many = Array.from({ length: 30 }, (_, i) => ({ type: "user", id: `u${i}`, text: "y".repeat(300) }));
    const byChars = normalizeTranscript(many, "ses_budget", { maxChars: 4000 });
    expect(byChars.truncated).toBe(true);
    expect(byChars.messages.length).toBeLessThan(30);
    expect(JSON.stringify(byChars.messages).length).toBeLessThanOrEqual(4200);
    expect(byChars.totalMessages).toBe(30);
    // Invalid/empty inputs degrade to an empty transcript.
    expect(normalizeTranscript(undefined, "ses_empty", { active: false })).toMatchObject({
      sessionID: "ses_empty",
      status: "idle",
      messages: [],
      totalMessages: 0,
    });
  });
});

describe("formatTranscriptText", () => {
  test("renders a readable chat log with thinking, tools, outputs, errors and usage", () => {
    const text = formatTranscriptText(normalizeTranscript(sampleContext(), "ses_1", { now: 1 }), { limit: 0 });
    expect(text).toContain("[user 22:13:20]");
    expect(text).toContain("Write hello.txt and reply DONE");
    expect(text).toContain("[assistant 22:13:20 · agent general · opencode-go/deepseek-v4.1-flash#default]");
    expect(text).toContain("[thinking] I should write the file.");
    expect(text).toContain('[tool write · completed · 500ms] input={"path":"/tmp/proj/hello.txt"');
    expect(text).toContain("> Created file successfully: hello.txt");
    expect(text).toContain("finish=tool-calls");
    expect(text).toContain("tokens in=1200 out=80");
    expect(text).toContain("cost=0.0012");
    expect(text).toContain("DONE");
    expect(text).toContain("[synthetic 22:13:23 · inbox]");
  });

  test("supports limits, omits reasoning/tools, and keeps the tail within maxChars", () => {
    const transcript = normalizeTranscript(sampleContext(), "ses_1", { now: 1 });
    const onlyLast = formatTranscriptText(transcript, { limit: 2 });
    expect(onlyLast).toContain("DONE");
    expect(onlyLast).not.toContain("Write hello.txt");
    expect(onlyLast).toContain("earlier transcript truncated (2 message(s)");

    const noThinking = formatTranscriptText(transcript, { includeReasoning: false, includeTools: false, limit: 0 });
    expect(noThinking).not.toContain("[thinking]");
    expect(noThinking).not.toContain("[tool write");
    expect(noThinking).toContain("DONE");

    const tail = formatTranscriptText(transcript, { limit: 0, maxChars: 300 });
    expect(tail).toContain("earlier transcript truncated");
    expect(tail.length).toBeLessThan(420);
    expect(tail).toContain("DONE");

    const errorText = formatTranscriptText(
      normalizeTranscript(
        [
          {
            type: "assistant",
            id: "aerr",
            finish: "error",
            error: { name: "ProviderError", message: "rate limited" },
            content: [
              { type: "tool", id: "t", name: "bash", state: { status: "error", input: { command: "x" }, error: "command failed" } },
            ],
          },
        ],
        "ses_err",
      ),
      { limit: 0 },
    );
    expect(errorText).toContain("! command failed");
    expect(errorText).toContain("! ProviderError: rate limited");
  });
});

describe("OpenCode host readSessionTranscript", () => {
  function fakeCtx(contextImpl: (input: any) => any) {
    return {
      model: { default: async () => ({ data: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } }) },
      experimental: { generate: { text: async () => ({ text: "x" }) } },
      session: {
        create: async () => ({ id: "ses_1" }),
        prompt: async () => ({}),
        wait: async () => undefined,
        context: async (input: any) => contextImpl(input),
      },
    };
  }

  test("reads and normalizes a session context with active status", async () => {
    const contexts: any[] = [];
    const host = createOpenCodeHost(fakeCtx((input) => {
      contexts.push(input);
      return { data: sampleContext() };
    }) as any, { directory: "/tmp/p" });
    const transcript = await host.readSessionTranscript!("ses_xyz", { active: true });
    expect(contexts).toEqual([{ sessionID: "ses_xyz" }]);
    expect(transcript.sessionID).toBe("ses_xyz");
    expect(transcript.status).toBe("running");
    expect(transcript.messages).toHaveLength(4);
    expect(transcript.messages[0].parts[0]).toEqual({ type: "text", text: "Write hello.txt and reply DONE" });

    const idle = await host.readSessionTranscript!("ses_xyz", { active: false });
    expect(idle.status).toBe("idle");
  });

  test("fails clearly when session.context is unavailable or errors", async () => {
    const noContext: any = fakeCtx(() => []);
    delete noContext.session.context;
    const host = createOpenCodeHost(noContext, { directory: "/tmp/p" });
    await expect(host.readSessionTranscript!("ses_1")).rejects.toThrow(/session.context is unavailable/);

    const failing = createOpenCodeHost(fakeCtx(() => {
      throw new Error("session gone");
    }) as any, { directory: "/tmp/p" });
    await expect(failing.readSessionTranscript!("ses_gone")).rejects.toThrow(/session gone/);
  });
});

describe("transcript store and durable agent snapshots", () => {
  test("migration 2 stores transcript snapshots and persists across reopen", () => {
    const dir = tempDir();
    const path = join(dir, "transcripts.db");
    const now = 1_700_000_000_000;
    const transcript = normalizeTranscript(sampleContext(), "ses_store", { now });
    {
      const store = new DurflowStore(path);
      store.createRun({
        id: "run_t",
        workflow: "test/agent",
        input: null,
        status: "pending",
        cancelRequested: false,
        currentSeq: 0,
        createdAt: now,
        updatedAt: now,
      });
      store.saveTranscript("run_t", 0, "ses_store", transcript, now);
      const updated: AgentTranscript = { ...transcript, status: "running", updatedAt: now + 100, messages: transcript.messages.slice(0, 2) };
      store.saveTranscript("run_t", 0, "ses_store", updated, now + 100);
      expect(store.listTranscripts("run_t")).toHaveLength(1);
      expect(store.getTranscript("run_t", 0)?.data.messages).toHaveLength(2);
      expect(store.getTranscript("run_t", 0)?.status).toBe("running");
      expect(store.getTranscript("missing", 0)).toBeUndefined();
      store.close();
    }
    const reopened = new DurflowStore(path);
    try {
      const stored = reopened.getTranscript("run_t", 0);
      expect(stored).toMatchObject({ runId: "run_t", seq: 0, sessionID: "ses_store", status: "running", updatedAt: now + 100 });
      expect(stored?.data.messages.map((m) => m.id)).toEqual(["msg_u1", "msg_a1"]);
      expect(reopened.listTranscripts("run_t").map((row) => [row.runId, row.seq])).toEqual([["run_t", 0]]);
    } finally {
      reopened.close();
    }
  });

  test("agent steps poll live transcripts while waiting and persist the final snapshot", async () => {
    const env = createTestRuntime({ transcriptPollIntervalMs: 25, pollIntervalMs: 10 });
    const gate = deferred();
    const waitStarted = deferred();
    const make = (status: AgentTranscript["status"], withTool: boolean, finalText?: string): AgentTranscript => ({
      sessionID: "ses_live",
      status,
      updatedAt: Date.now(),
      totalMessages: 2,
      truncated: false,
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Write and reply" }] },
        {
          id: "a1",
          role: "assistant",
          ...(finalText ? { finish: "stop" } : {}),
          parts: [
            { type: "reasoning", text: withTool ? "Thinking about tools" : "Thinking…" },
            ...(withTool
              ? [{ type: "tool" as const, id: "c1", name: "write", status: finalText ? "completed" : "running", input: { path: "x.txt", content: "hi" }, ...(finalText ? { output: "ok" } : {}) }]
              : []),
            ...(finalText ? [{ type: "text" as const, text: finalText }] : []),
          ],
        },
      ],
    });
    let current = make("running", false);
    env.host.transcriptImpl = async (sessionID, options) => ({
      ...current,
      sessionID,
      status: options?.active ? "running" : current.status,
    });
    env.host.waitImpl = async () => {
      waitStarted.resolve();
      await gate.promise;
    };
    env.runtime.register({
      name: "test/live-agent",
      async handler(ctx) {
        return ctx.agent({ prompt: "Write and reply", agent: "general" });
      },
    });
    env.runtime.createRun({ workflow: "test/live-agent", input: null, id: "run_live" });
    const draining = env.runtime.drain();
    await waitStarted.promise;

    // Initial snapshot before tool call is journaled while the agent runs.
    await waitFor(() => (env.runtime.store.getTranscript("run_live", 0) ? true : undefined), { timeoutMs: 1000 });
    expect(env.runtime.store.getTranscript("run_live", 0)?.data.messages[1].parts.map((part) => part.type)).toEqual(["reasoning"]);
    const liveResult = await env.runtime.getRunTranscripts("run_live");
    expect(liveResult.runStatus).toBe("running");
    expect(liveResult.transcripts).toHaveLength(1);
    expect(liveResult.transcripts[0]).toMatchObject({
      sessionID: "ses_0001",
      seq: 0,
      kind: "agent",
      name: "agent",
      operationStatus: "running",
      active: true,
      operationSeqs: [0],
    });

    // Simulate streaming content/tool state changing while in progress.
    current = make("running", true);
    await waitFor(
      () => {
        const stored = env.runtime.store.getTranscript("run_live", 0);
        const part = stored?.data.messages[1]?.parts.find((item) => item.type === "tool") as any;
        return part && part.status === "running" ? true : undefined;
      },
      { timeoutMs: 1500, intervalMs: 15, message: "live transcript tool snapshot was not persisted" },
    );
    expect(env.host.transcriptCalls.length).toBeGreaterThan(2);
    expect(env.host.transcriptCalls.every((call) => call.sessionID === "ses_0001")).toBe(true);

    // Complete the agent: final transcript is persisted and served from storage.
    current = make("idle", true, "DONE");
    gate.resolve();
    await draining;
    const finalRows = env.runtime.store.listTranscripts("run_live");
    expect(finalRows).toHaveLength(1);
    expect(finalRows[0].data.messages[1].parts.map((part) => part.type)).toEqual(["reasoning", "tool", "text"]);
    const final = await env.runtime.getRunTranscripts("run_live");
    expect(final.runStatus).toBe("completed");
    expect(final.transcripts[0]).toMatchObject({ active: false, operationStatus: "completed", kind: "agent" });
    expect(final.transcripts[0].transcript.messages[1].parts[2]).toEqual({ type: "text", text: "DONE" });

    // After completion the stored snapshot is used even if the host context disappears.
    env.host.transcriptImpl = () => {
      throw new Error("session deleted");
    };
    const archived = await env.runtime.getRunTranscripts("run_live");
    expect(archived.transcripts[0].transcript.messages[1].parts[2]).toEqual({ type: "text", text: "DONE" });
    await expect(env.runtime.getRunTranscripts("missing")).rejects.toThrow(/was not found/);
    await env.runtime.close();
  });

  test("getRunTranscripts returns empty list for runs without agent/lifecycle ops", async () => {
    const env = createTestRuntime();
    env.runtime.register({ name: "test/plain", async handler(ctx) { return ctx.step("work", () => 42); } });
    env.runtime.createRun({ workflow: "test/plain", id: "run_plain" });
    await env.runtime.drain();
    expect(await env.runtime.getRunTranscripts("run_plain")).toEqual({ runId: "run_plain", runStatus: "completed", transcripts: [] });
    await env.runtime.close();
  });
});
