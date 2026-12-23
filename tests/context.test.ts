import { describe, expect, test } from "bun:test";
import { DurflowError } from "../src/core/errors.js";
import { stablePromptID } from "../src/core/context.js";
import { createTestRuntime, seedRun } from "./helpers.js";

const DEFAULT_MODEL = { providerID: "opencode-go", id: "deepseek-v4.1-flash" };

describe("ctx.generate", () => {
  test("runs through the host default model as a durable generate operation", async () => {
    const env = createTestRuntime();
    env.host.generateImpl = (request) => ({ text: `answer:${request.prompt}` });
    env.runtime.register({
      name: "demo/generate",
      async handler(ctx, input) {
        return ctx.generate(input.prompt);
      },
    });
    env.runtime.createRun({ workflow: "demo/generate", id: "run_gen", input: { prompt: "hello" } });
    await env.runtime.drain();

    const detail = env.runtime.getRunDetail("run_gen");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({
      text: "answer:hello",
      model: "opencode-go/deepseek-v4.1-flash",
      modelRef: DEFAULT_MODEL,
    });
    expect(env.host.generateCalls).toHaveLength(1);
    expect(env.host.generateCalls[0].prompt).toBe("hello");
    expect(env.host.generateCalls[0].model).toEqual(DEFAULT_MODEL);
    expect(detail.operations).toHaveLength(1);
    expect(detail.operations[0]).toMatchObject({
      seq: 0,
      kind: "generate",
      name: "generate",
      status: "completed",
      attempts: 1,
      result: { text: "answer:hello", model: "opencode-go/deepseek-v4.1-flash" },
    });
    expect(detail.events.map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
      "step.started",
      "step.completed",
      "run.completed",
    ]);
    expect(detail.events.find((event) => event.type === "step.completed")?.data).toMatchObject({
      seq: 0,
      kind: "generate",
      name: "generate",
    });
    await env.runtime.close();
  });

  test("supports system prompts, explicit provider/model/variant specs and step names, and memoizes across replay", async () => {
    const env = createTestRuntime();
    let calls = 0;
    env.host.generateImpl = (request) => {
      calls += 1;
      return { text: `generated-${calls}-${request.prompt}` };
    };
    env.runtime.register({
      name: "demo/generate-options",
      async handler(ctx) {
        const first = await ctx.generate({
          prompt: "first prompt",
          system: "You are terse.",
          model: "acme/chat-1#high",
          stepName: "draft",
        });
        await ctx.sleep(1000);
        const second = await ctx.generate("second prompt");
        return { first, second };
      },
    });
    env.runtime.createRun({ workflow: "demo/generate-options", id: "run_gen_opts" });
    await env.runtime.drain();
    expect(calls).toBe(1);
    expect(env.host.generateCalls).toHaveLength(1);
    expect(env.host.generateCalls[0].prompt).toBe("You are terse.\n\nfirst prompt");
    expect(env.host.generateCalls[0].model).toEqual({ providerID: "acme", id: "chat-1", variant: "high" });
    expect(env.runtime.getRun("run_gen_opts")?.status).toBe("waiting");

    env.clock.advance(1000);
    await env.runtime.drain();
    // The completed generate op is replayed from history, not called again.
    expect(calls).toBe(2);
    expect(env.host.generateCalls).toHaveLength(2);
    expect(env.host.generateCalls[1].prompt).toBe("second prompt");
    expect(env.host.generateCalls[1].model).toEqual(DEFAULT_MODEL);
    const detail = env.runtime.getRunDetail("run_gen_opts");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({
      first: {
        text: "generated-1-You are terse.\n\nfirst prompt",
        model: "acme/chat-1#high",
        modelRef: { providerID: "acme", id: "chat-1", variant: "high" },
      },
      second: {
        text: "generated-2-second prompt",
        model: "opencode-go/deepseek-v4.1-flash",
        modelRef: DEFAULT_MODEL,
      },
    });
    expect(detail.operations.map((op) => [op.kind, op.name, op.status])).toEqual([
      ["generate", "draft", "completed"],
      ["sleep", "sleep", "completed"],
      ["generate", "generate", "completed"],
    ]);
    await env.runtime.close();
  });

  test("retries transient provider failures and stops on non-retryable errors", async () => {
    const env = createTestRuntime();
    let calls = 0;
    env.host.generateImpl = () => {
      calls += 1;
      if (calls < 3) throw new Error(`transient ${calls}`);
      return { text: "finally" };
    };
    env.runtime.register({
      name: "demo/generate-retry",
      async handler(ctx) {
        return ctx.generate({ prompt: "go", retries: 2, retryDelayMs: 1 });
      },
    });
    env.runtime.createRun({ workflow: "demo/generate-retry", id: "run_gen_retry" });
    await env.runtime.drain();
    expect(calls).toBe(3);
    let detail = env.runtime.getRunDetail("run_gen_retry");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ text: "finally", model: "opencode-go/deepseek-v4.1-flash", modelRef: DEFAULT_MODEL });
    expect(detail.operations[0]).toMatchObject({ attempts: 3, status: "completed", kind: "generate" });
    expect(detail.events.filter((event) => event.type === "step.retrying")).toHaveLength(2);

    let hardCalls = 0;
    env.host.generateImpl = () => {
      hardCalls += 1;
      const error = new Error("bad request") as Error & { retryable?: boolean };
      error.retryable = false;
      throw error;
    };
    env.runtime.register({
      name: "demo/generate-hard-fail",
      async handler(ctx) {
        return ctx.generate({ prompt: "go", retries: 5, retryDelayMs: 1 });
      },
    });
    env.runtime.createRun({ workflow: "demo/generate-hard-fail", id: "run_gen_hard" });
    await env.runtime.drain();
    expect(hardCalls).toBe(1);
    detail = env.runtime.getRunDetail("run_gen_hard");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.message).toBe("bad request");
    expect(detail.operations[0]).toMatchObject({ kind: "generate", attempts: 1, status: "failed" });
    await env.runtime.close();
  });

  test("omits model fields when no default model is available and validates prompts", async () => {
    const env = createTestRuntime();
    env.host.defaultModel = undefined;
    env.runtime.register({
      name: "demo/no-model",
      async handler(ctx) {
        const result = await ctx.generate("no default");
        let code = "";
        try {
          await ctx.generate({ prompt: 5 as any });
        } catch (error) {
          code = (error as DurflowError).code;
        }
        return { result, code };
      },
    });
    env.runtime.createRun({ workflow: "demo/no-model", id: "run_no_model" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_no_model");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ result: { text: "generated: no default" }, code: "invalid_generate" });
    expect(env.host.generateCalls[0].model).toBeUndefined();
    await env.runtime.close();
  });

  test("invalid host results fail the generate step", async () => {
    const env = createTestRuntime();
    env.host.generateImpl = () => ({ text: 42 as any });
    env.runtime.register({
      name: "demo/bad-generate",
      async handler(ctx) {
        return ctx.generate({ prompt: "x", retries: 0 });
      },
    });
    env.runtime.createRun({ workflow: "demo/bad-generate", id: "run_bad_gen" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_bad_gen");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.code).toBe("invalid_host_result");
    await env.runtime.close();
  });
});

describe("ctx.agent", () => {
  test("creates a child session, sends an idempotent prompt, waits and records the result durably", async () => {
    const env = createTestRuntime();
    env.host.defaultModel = DEFAULT_MODEL;
    env.runtime.register({
      name: "demo/agent",
      async handler(ctx, input) {
        return ctx.agent({
          prompt: input.prompt,
          agent: "build",
          model: "opencode-go/deepseek-v4.1-flash",
          title: "Custom title",
          permissions: [{ action: "*", resource: "*", effect: "allow" }],
          stepName: "researcher",
        });
      },
    });
    env.runtime.createRun({ workflow: "demo/agent", id: "run_agent", input: { prompt: "Do the thing" } });
    await env.runtime.drain();

    const expectedPromptID = stablePromptID("run_agent", 0);
    expect(env.host.createCalls).toEqual([
      {
        title: "Custom title",
        agent: "build",
        model: DEFAULT_MODEL,
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
        metadata: { durflow: true, durflowRunId: "run_agent", durflowWorkflow: "demo/agent", durflowStepSeq: 0 },
      },
    ]);
    expect(env.host.promptCalls).toEqual([
      { sessionID: "ses_0001", id: expectedPromptID, text: "Do the thing" },
    ]);
    expect(expectedPromptID).toMatch(/^msg_[0-9a-f]{26}$/);
    expect(env.host.waitCalls.map((call) => call.sessionID)).toEqual(["ses_0001"]);
    expect(env.host.readCalls).toEqual(["ses_0001"]);

    const detail = env.runtime.getRunDetail("run_agent");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({
      text: "agent reply: Do the thing",
      sessionID: "ses_0001",
      agent: "build",
      model: "opencode-go/deepseek-v4.1-flash",
      usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
    });
    expect(detail.operations).toHaveLength(1);
    expect(detail.operations[0]).toMatchObject({
      seq: 0,
      kind: "agent",
      name: "researcher",
      status: "completed",
      attempts: 1,
    });
    expect(detail.operations[0].progress).toEqual({
      v: 1,
      sessionID: "ses_0001",
      promptID: expectedPromptID,
      promptSent: true,
    });
    await env.runtime.close();
  });

  test("defaults agent to general, derives the title, and memoizes across replay", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/agent-defaults",
      async handler(ctx) {
        const first = await ctx.agent("first task");
        await ctx.sleep(1000);
        const second = await ctx.agent("second task");
        return { first, second };
      },
    });
    env.runtime.createRun({ workflow: "demo/agent-defaults", id: "run_agent_defs" });
    await env.runtime.drain();
    expect(env.host.createCalls).toHaveLength(1);
    expect(env.host.createCalls[0].agent).toBe("general");
    expect(env.host.createCalls[0].title).toBe("Durflow run_agent_defs step 0");
    expect(env.host.createCalls[0].model).toEqual(DEFAULT_MODEL);
    expect(env.host.createCalls[0].permissions).toBeUndefined();
    expect(env.host.promptCalls).toHaveLength(1);
    expect(env.host.promptCalls[0].id).toBe(stablePromptID("run_agent_defs", 0));

    env.clock.advance(1000);
    await env.runtime.drain();
    // First agent step is replayed from history: only the second creates a session.
    expect(env.host.createCalls).toHaveLength(2);
    expect(env.host.createCalls[1].title).toBe("Durflow run_agent_defs step 2");
    expect(env.host.promptCalls.map((call) => call.text)).toEqual(["first task", "second task"]);
    expect(env.host.promptCalls[1].id).toBe(stablePromptID("run_agent_defs", 2));
    const detail = env.runtime.getRunDetail("run_agent_defs");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({
      first: { text: "agent reply: first task", sessionID: "ses_0001" },
      second: { text: "agent reply: second task", sessionID: "ses_0002" },
    });
    expect(detail.operations.map((op) => [op.seq, op.kind, op.status])).toEqual([
      [0, "agent", "completed"],
      [1, "sleep", "completed"],
      [2, "agent", "completed"],
    ]);
    await env.runtime.close();
  });

  test("re-attaches to an existing session after a crash when the prompt was already sent", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    const promptID = "msg_preexisting";
    env.host.sessions.set("ses_preexisting", {
      request: { title: "old" },
      prompts: [{ sessionID: "ses_preexisting", id: promptID, text: "resume me" }],
      resultText: "resumed answer",
    });
    seedRun(env.runtime.store, {
      id: "run_agent_recover",
      workflow: "demo/agent-recover",
      status: "running",
      startedAt: now - 500,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [
        {
          seq: 0,
          kind: "agent",
          name: "agent",
          status: "running",
          attempts: 1,
          progress: { v: 1, sessionID: "ses_preexisting", promptID, promptSent: true },
        },
      ],
    });
    env.runtime.register({
      name: "demo/agent-recover",
      async handler(ctx) {
        return ctx.agent("resume me");
      },
    });
    await env.runtime.drain();
    expect(env.host.createCalls).toHaveLength(0);
    expect(env.host.promptCalls).toHaveLength(0);
    expect(env.host.waitCalls.map((call) => call.sessionID)).toEqual(["ses_preexisting"]);
    expect(env.host.readCalls).toEqual(["ses_preexisting"]);
    const detail = env.runtime.getRunDetail("run_agent_recover");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({ text: "resumed answer", sessionID: "ses_preexisting" });
    expect(detail.operations[0]).toMatchObject({ status: "completed", attempts: 2 });
    expect(detail.events.some((event) => event.type === "run.reclaimed")).toBe(true);
    await env.runtime.close();
  });

  test("after a crash between session creation and prompt send it reuses the session with a deterministic prompt id", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    env.host.sessions.set("ses_created", { request: { title: "old" }, prompts: [] });
    seedRun(env.runtime.store, {
      id: "run_agent_recover2",
      workflow: "demo/agent-recover2",
      status: "running",
      startedAt: now - 500,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [
        {
          seq: 0,
          kind: "agent",
          name: "agent",
          status: "running",
          attempts: 1,
          progress: { v: 1, sessionID: "ses_created" },
        },
      ],
    });
    env.runtime.register({
      name: "demo/agent-recover2",
      async handler(ctx) {
        return ctx.agent("hello again");
      },
    });
    await env.runtime.drain();
    expect(env.host.createCalls).toHaveLength(0);
    expect(env.host.promptCalls).toEqual([
      { sessionID: "ses_created", id: stablePromptID("run_agent_recover2", 0), text: "hello again" },
    ]);
    const detail = env.runtime.getRunDetail("run_agent_recover2");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({ text: "agent reply: hello again", sessionID: "ses_created" });
    expect(detail.operations[0].progress).toEqual({
      v: 1,
      sessionID: "ses_created",
      promptID: stablePromptID("run_agent_recover2", 0),
      promptSent: true,
    });
    await env.runtime.close();
  });

  test("retries a transient prompt failure without creating a duplicate session or prompt id", async () => {
    const env = createTestRuntime();
    let promptAttempts = 0;
    env.host.promptImpl = async (request) => {
      promptAttempts += 1;
      if (promptAttempts === 1) throw new Error("temporary prompt failure");
      const session = env.host.sessions.get(request.sessionID);
      if (!session) throw new Error("missing session");
      session.prompts.push(request);
    };
    env.runtime.register({
      name: "demo/agent-prompt-retry",
      async handler(ctx) {
        return ctx.agent({ prompt: "retry me", retries: 1, retryDelayMs: 1 });
      },
    });
    env.runtime.createRun({ workflow: "demo/agent-prompt-retry", id: "run_agent_retry" });
    await env.runtime.drain();
    expect(env.host.createCalls).toHaveLength(1);
    expect(env.host.promptCalls).toHaveLength(2);
    expect(env.host.promptCalls[0].sessionID).toBe(env.host.promptCalls[1].sessionID);
    expect(env.host.promptCalls[0].id).toBe(env.host.promptCalls[1].id);
    expect(env.host.promptCalls[0].id).toBe(stablePromptID("run_agent_retry", 0));
    expect(env.host.waitCalls).toHaveLength(1);
    const detail = env.runtime.getRunDetail("run_agent_retry");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({ text: "agent reply: retry me", sessionID: "ses_0001" });
    expect(detail.operations[0]).toMatchObject({ status: "completed", attempts: 2 });
    await env.runtime.close();
  });

  test("exhausted read failures fail the run while keeping the original child session", async () => {
    const env = createTestRuntime();
    const now = env.clock.time;
    seedRun(env.runtime.store, {
      id: "run_agent_fail",
      workflow: "demo/agent-fail",
      status: "running",
      startedAt: now - 500,
      leaseOwner: "dead",
      leaseExpiresAt: now - 10,
      ops: [
        {
          seq: 0,
          kind: "agent",
          name: "agent",
          status: "running",
          attempts: 1,
          progress: { v: 1, sessionID: "ses_fail", promptID: "msg_fail", promptSent: true },
        },
      ],
    });
    env.host.sessions.set("ses_fail", { request: { title: "x" }, prompts: [] });
    env.host.readImpl = () => {
      throw new Error("could not read session");
    };
    env.runtime.register({
      name: "demo/agent-fail",
      async handler(ctx) {
        return ctx.agent({ prompt: "x", retries: 1, retryDelayMs: 1 });
      },
    });
    await env.runtime.drain();
    // No duplicated session/prompt; read is retried within the same child session.
    expect(env.host.createCalls).toHaveLength(0);
    expect(env.host.promptCalls).toHaveLength(0);
    expect(env.host.waitCalls).toHaveLength(2);
    expect(env.host.readCalls).toHaveLength(2);
    const detail = env.runtime.getRunDetail("run_agent_fail");
    expect(detail.run.status).toBe("failed");
    expect(detail.run.error?.message).toBe("could not read session");
    expect(detail.operations[0]).toMatchObject({ kind: "agent", name: "agent", status: "failed" });
    expect(detail.operations[0].progress).toEqual({
      v: 1,
      sessionID: "ses_fail",
      promptID: "msg_fail",
      promptSent: true,
    });
    await env.runtime.close();
  });

  test("validates the prompt and fails when the host cannot create a session", async () => {
    const env = createTestRuntime();
    env.runtime.register({
      name: "demo/agent-invalid",
      async handler(ctx) {
        const codes: string[] = [];
        try {
          await ctx.agent({ prompt: "   " });
        } catch (error) {
          codes.push((error as DurflowError).code);
        }
        env.host.createSession = async () => {
          throw new Error("session create exploded");
        };
        try {
          await ctx.agent({ prompt: "valid", retries: 0 });
        } catch (error) {
          codes.push((error as Error).message);
        }
        return codes;
      },
    });
    env.runtime.createRun({ workflow: "demo/agent-invalid", id: "run_agent_invalid" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_agent_invalid");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual(["invalid_agent", "session create exploded"]);
    const failedOp = detail.operations.find((op) => op.kind === "agent" && op.status === "failed");
    expect(failedOp?.error?.message).toBe("session create exploded");
    await env.runtime.close();
  });
});
