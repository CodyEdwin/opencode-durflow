import { describe, expect, test } from "bun:test";
import { ConfigurationError, DurflowError } from "../src/core/errors.js";
import { DurflowRuntime } from "../src/core/runtime.js";
import {
  modelRefToString,
  normalizeModelSpec,
  parseModelSpec,
} from "../src/host/types.js";
import { createOpenCodeHost } from "../src/host/opencode.js";
import { extractFinalAssistant, extractMessages, normalizeDefaultModel } from "../src/host/extract.js";
import { tempProject } from "./helpers.js";

function makeOpenCodeCtx(overrides: {
  generateText?: (input: any) => Promise<any>;
  messages?: any[];
} = {}) {
  const calls: Record<string, any[]> = {
    generate: [],
    create: [],
    prompt: [],
    wait: [],
    context: [],
    remove: [],
    modelDefault: [],
  };
  const messages = overrides.messages ?? [
    { type: "user", id: "msg_u1", text: "hi" },
    {
      type: "assistant",
      id: "msg_a1",
      agent: "general",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "default" },
      tokens: { input: 100, output: 20, reasoning: 3 },
      cost: 0.002,
      content: [
        { type: "reasoning", text: "thinking" },
        { type: "text", text: "Hello from child session." },
      ],
    },
  ];
  const ctx: any = {
    model: {
      default: async () => {
        calls.modelDefault.push({});
        return {
          location: { directory: "/tmp/project" },
          data: { providerID: "opencode-go", id: "deepseek-v4.1-flash", modelID: "deepseek-v4.1-flash" },
        };
      },
    },
    experimental: {
      generate: {
        text: async (input: any) => {
          calls.generate.push(input);
          if (overrides.generateText) return overrides.generateText(input);
          return { text: `generated:${input.prompt}` };
        },
      },
    },
    session: {
      create: async (input: any) => {
        calls.create.push(input);
        return { id: "ses_fake1", projectID: "p", location: input.location };
      },
      prompt: async (input: any) => {
        calls.prompt.push(input);
        return { id: input.id, type: "user" };
      },
      wait: async (input: any) => {
        calls.wait.push(input);
      },
      context: async (input: any) => {
        calls.context.push(input);
        return messages;
      },
      remove: async (input: any) => {
        calls.remove.push(input);
      },
    },
  };
  return { ctx, calls, messages };
}

describe("model specs", () => {
  test("parseModelSpec parses provider/model and optional variants", () => {
    expect(parseModelSpec("opencode-go/deepseek-v4.1-flash")).toEqual({
      providerID: "opencode-go",
      id: "deepseek-v4.1-flash",
    });
    expect(parseModelSpec(" acme/model-x#high ")).toEqual({ providerID: "acme", id: "model-x", variant: "high" });
    expect(parseModelSpec("openrouter/meta/llama-3#default")).toEqual({
      providerID: "openrouter",
      id: "meta/llama-3",
    });
    expect(parseModelSpec("acme/x#")).toEqual({ providerID: "acme", id: "x" });
    for (const bad of ["", "  ", "no-slash", "/leading", "trailing/", "#variant"]) {
      expect(() => parseModelSpec(bad)).toThrow(ConfigurationError);
    }
  });

  test("normalizeModelSpec and modelRefToString round-trip objects and strings", () => {
    expect(normalizeModelSpec(undefined)).toBeUndefined();
    expect(normalizeModelSpec("acme/m#fast")).toEqual({ providerID: "acme", id: "m", variant: "fast" });
    expect(normalizeModelSpec({ providerID: "acme", id: "m" })).toEqual({ providerID: "acme", id: "m" });
    expect(normalizeModelSpec({ providerID: "acme", id: "m", variant: "default" })).toEqual({
      providerID: "acme",
      id: "m",
    });
    expect(() => normalizeModelSpec({ providerID: "acme" } as any)).toThrow(ConfigurationError);
    expect(() => normalizeModelSpec(42 as any)).toThrow(ConfigurationError);
    expect(modelRefToString(undefined)).toBeUndefined();
    expect(modelRefToString({ providerID: "a", id: "b" })).toBe("a/b");
    expect(modelRefToString({ providerID: "a", id: "b", variant: "high" })).toBe("a/b#high");
  });
});

describe("normalizeDefaultModel", () => {
  test("handles wrapped, direct and variant shapes", () => {
    expect(
      normalizeDefaultModel({
        location: { directory: "/x" },
        data: { providerID: "opencode-go", id: "deepseek-v4.1-flash", modelID: "deepseek-v4.1-flash" },
      }),
    ).toEqual({ providerID: "opencode-go", id: "deepseek-v4.1-flash" });
    expect(normalizeDefaultModel({ providerID: "p", modelID: "m1", id: "ignored" })).toEqual({
      providerID: "p",
      id: "m1",
    });
    expect(normalizeDefaultModel({ providerID: "p", id: "m2", variant: "high" })).toEqual({
      providerID: "p",
      id: "m2",
      variant: "high",
    });
    expect(normalizeDefaultModel({ providerID: "p", id: "m2", variant: "default" })).toEqual({
      providerID: "p",
      id: "m2",
    });
    expect(normalizeDefaultModel({ providerID: "p" })).toBeUndefined();
    expect(normalizeDefaultModel({ id: "m" })).toBeUndefined();
    expect(normalizeDefaultModel(null)).toBeUndefined();
    expect(normalizeDefaultModel("string")).toBeUndefined();
  });
});

describe("extractFinalAssistant", () => {
  test("picks the newest assistant message with text and collects metadata", () => {
    const messages = [
      { type: "user", id: "msg_u", text: "question" },
      { type: "assistant", id: "msg_tool", content: [{ type: "reasoning", text: "thinking" }] },
      {
        type: "assistant",
        id: "msg_final",
        agent: "build",
        model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "high" },
        tokens: { input: 123, output: 45, reasoning: 6 },
        cost: 0.01,
        content: [
          { type: "reasoning", text: "secret thinking" },
          { type: "text", text: "  Final answer.  " },
          { type: "text", text: "Second line." },
        ],
      },
      { type: "idle" },
    ];
    expect(extractFinalAssistant(messages, "ses_1")).toEqual({
      text: "Final answer.\nSecond line.",
      sessionID: "ses_1",
      messageID: "msg_final",
      agent: "build",
      model: "opencode-go/deepseek-v4.1-flash#high",
      usage: { inputTokens: 123, outputTokens: 45, reasoningTokens: 6, cost: 0.01 },
    });
  });

  test("handles wrapped context payloads, role fields and string content", () => {
    expect(extractMessages({ data: [{ role: "assistant", content: "wrapped" }] })).toHaveLength(1);
    expect(extractMessages({ data: { messages: [{ type: "assistant", text: "deep" }] } })).toEqual([
      { type: "assistant", text: "deep" },
    ]);
    expect(extractMessages({ messages: [{ type: "assistant", text: "plain" }] })).toEqual([
      { type: "assistant", text: "plain" },
    ]);
    expect(extractMessages({ unknown: true })).toEqual([]);
    expect(extractFinalAssistant({ data: [{ role: "assistant", text: "hello", id: "msg_x" }] }, "ses_x")).toEqual({
      text: "hello",
      sessionID: "ses_x",
      messageID: "msg_x",
    });
    expect(extractFinalAssistant([{ type: "assistant", content: "string content" }], "ses_y").text).toBe("string content");
    expect(extractFinalAssistant([{ type: "assistant", parts: [{ type: "text", text: "part text" }] }], "ses_z").text).toBe(
      "part text",
    );
  });

  test("falls back to an empty assistant entry and throws when there is none", () => {
    const fallback = extractFinalAssistant(
      [
        { type: "assistant", id: "msg_only", content: [{ type: "reasoning", text: "no text yet" }] },
        { type: "user", text: "later" },
      ],
      "ses_f",
    );
    expect(fallback.text).toBe("");
    expect(fallback.messageID).toBe("msg_only");
    expect(() => extractFinalAssistant([{ type: "user", text: "hi" }], "ses_none")).toThrow(/no assistant response/);
    expect(() => extractFinalAssistant({ data: [] }, "ses_none2")).toThrow(/no assistant response/);
  });
});

describe("OpenCode host adapter", () => {
  test("resolveModel uses explicit specs first and falls back to ctx.model.default", async () => {
    const { ctx, calls } = makeOpenCodeCtx();
    const host = createOpenCodeHost(ctx, { directory: "/tmp/project" });
    expect(host.name).toBe("opencode");
    expect(await host.resolveModel("acme/chat#high")).toEqual({ providerID: "acme", id: "chat", variant: "high" });
    expect(calls.modelDefault).toHaveLength(0);
    expect(await host.resolveModel()).toEqual({ providerID: "opencode-go", id: "deepseek-v4.1-flash" });
    expect(calls.modelDefault).toHaveLength(1);

    ctx.model.default = async () => ({ data: { providerID: "other", id: "x" } });
    expect(await host.resolveModel()).toEqual({ providerID: "other", id: "x" });
    ctx.model.default = async () => undefined;
    expect(await host.resolveModel()).toBeUndefined();
    ctx.model.default = async () => {
      throw new Error("no models yet");
    };
    expect(await host.resolveModel()).toBeUndefined();
  });

  test("generateText calls experimental.generate.text with model when resolved", async () => {
    const { ctx, calls } = makeOpenCodeCtx();
    const host = createOpenCodeHost(ctx, { directory: "/tmp/project" });
    const result = await host.generateText({ prompt: "hello", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } });
    expect(result).toEqual({ text: "generated:hello" });
    expect(calls.generate).toEqual([{ prompt: "hello", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } }]);
    await host.generateText({ prompt: "no model" });
    expect(calls.generate[1]).toEqual({ prompt: "no model" });
  });

  test("generateText falls back to ctx.generate.text, validates results and handles abort/errors", async () => {
    const { ctx } = makeOpenCodeCtx();
    const fallbackCalls: any[] = [];
    ctx.experimental = undefined;
    ctx.generate = { text: async (input: any) => (fallbackCalls.push(input), { text: "legacy" }) };
    const host = createOpenCodeHost(ctx, { directory: "/tmp/project" });
    expect(await host.generateText({ prompt: "old runtime" })).toEqual({ text: "legacy" });
    expect(fallbackCalls).toEqual([{ prompt: "old runtime" }]);

    ctx.generate = undefined;
    await expect(host.generateText({ prompt: "x" })).rejects.toBeInstanceOf(ConfigurationError);

    const bad = makeOpenCodeCtx({ generateText: async () => ({}) });
    const badHost = createOpenCodeHost(bad.ctx, { directory: "/tmp/project" });
    await expect(badHost.generateText({ prompt: "x" })).rejects.toThrow(/returned no text/);

    const abort = new AbortController();
    abort.abort(new DurflowError("stop now", { code: "stopped" }));
    const other = makeOpenCodeCtx();
    const otherHost = createOpenCodeHost(other.ctx, { directory: "/tmp/project" });
    await expect(otherHost.generateText({ prompt: "x", signal: abort.signal })).rejects.toThrow("stop now");
    expect(other.calls.generate).toHaveLength(0);

    const thrown = makeOpenCodeCtx({
      generateText: async () => {
        throw new Error("provider down");
      },
    });
    const thrownHost = createOpenCodeHost(thrown.ctx, { directory: "/tmp/project" });
    await expect(thrownHost.generateText({ prompt: "x" })).rejects.toThrow("provider down");
  });

  test("session lifecycle delegates with the right payloads and extracts results", async () => {
    const { ctx, calls, messages } = makeOpenCodeCtx();
    const host = createOpenCodeHost(ctx, { directory: "/tmp/my-project" });
    const model = { providerID: "opencode-go", id: "deepseek-v4.1-flash" };
    const created = await host.createSession({
      title: "Durflow step",
      agent: "build",
      model,
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      metadata: { durflowRunId: "run_1" },
    });
    expect(created).toEqual({ sessionID: "ses_fake1" });
    expect(calls.create).toEqual([
      {
        title: "Durflow step",
        location: { directory: "/tmp/my-project" },
        agent: "build",
        model,
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
        metadata: { durflowRunId: "run_1" },
      },
    ]);

    await host.promptSession({ sessionID: "ses_fake1", id: "msg_abc", text: "do it" });
    expect(calls.prompt).toEqual([{ sessionID: "ses_fake1", id: "msg_abc", text: "do it", delivery: "steer" }]);

    await host.waitSession("ses_fake1");
    expect(calls.wait).toEqual([{ sessionID: "ses_fake1" }]);

    const result = await host.readSessionResult("ses_fake1");
    expect(calls.context).toEqual([{ sessionID: "ses_fake1" }]);
    expect(result).toEqual({
      text: "Hello from child session.",
      sessionID: "ses_fake1",
      messageID: "msg_a1",
      agent: "general",
      model: "opencode-go/deepseek-v4.1-flash",
      usage: { inputTokens: 100, outputTokens: 20, reasoningTokens: 3, cost: 0.002 },
    });
    expect(messages).toHaveLength(2);

    await host.deleteSession?.("ses_fake1");
    expect(calls.remove).toEqual([{ sessionID: "ses_fake1" }]);
  });

  test("session creation accepts wrapped ids, rejects missing ids and reports missing APIs", async () => {
    const { ctx } = makeOpenCodeCtx();
    ctx.session.create = async () => ({ data: { id: "ses_wrapped" } });
    const host = createOpenCodeHost(ctx, { directory: "/tmp/p" });
    expect(await host.createSession({ title: "x" })).toEqual({ sessionID: "ses_wrapped" });

    ctx.session.create = async () => ({});
    await expect(host.createSession({ title: "x" })).rejects.toThrow(/no session id/);

    const broken: any = {};
    const brokenHost = createOpenCodeHost(broken, { directory: "/tmp/p" });
    await expect(brokenHost.createSession({ title: "x" })).rejects.toBeInstanceOf(ConfigurationError);
    await expect(brokenHost.promptSession({ sessionID: "s", id: "msg_x", text: "x" })).rejects.toBeInstanceOf(
      ConfigurationError,
    );
    await expect(brokenHost.waitSession("s")).rejects.toBeInstanceOf(ConfigurationError);
    await expect(brokenHost.readSessionResult("s")).rejects.toBeInstanceOf(ConfigurationError);
    await expect(brokenHost.deleteSession?.("s")).resolves.toBeUndefined();
  });

  test("waitSession honors abort signals and propagates wait errors", async () => {
    const { ctx } = makeOpenCodeCtx();
    let releaseWait: (() => void) | undefined;
    ctx.session.wait = () =>
      new Promise<void>((resolve) => {
        releaseWait = resolve;
      });
    const host = createOpenCodeHost(ctx, { directory: "/tmp/p" });

    const abort = new AbortController();
    const pending = host.waitSession("ses_x", abort.signal);
    abort.abort(new DurflowError("cancelled while waiting", { code: "cancelled" }));
    await expect(pending).rejects.toThrow("cancelled while waiting");
    releaseWait?.();

    const preAborted = new AbortController();
    preAborted.abort(new Error("already stopped"));
    await expect(host.waitSession("ses_x", preAborted.signal)).rejects.toThrow("already stopped");

    ctx.session.wait = async () => {
      throw new Error("wait backend failed");
    };
    await expect(host.waitSession("ses_x")).rejects.toThrow("wait backend failed");
  });

  test("integrates with the runtime for generate and agent steps end to end", async () => {
    const { ctx, calls } = makeOpenCodeCtx();
    const directory = tempProject();
    const host = createOpenCodeHost(ctx, { directory });
    const runtime = new DurflowRuntime({ storePath: ":memory:", host, clock: () => 1000, instanceId: "host-test" });
    runtime.register({
      name: "demo/opencode-host",
      async handler(workflowCtx) {
        const generated = await workflowCtx.generate("Say hi");
        const agent = await workflowCtx.agent({ prompt: "Do the work", agent: "build", stepName: "worker" });
        return { generated: generated.text, agent: agent.text, sessionID: agent.sessionID };
      },
    });
    runtime.createRun({ workflow: "demo/opencode-host", id: "run_host" });
    await runtime.drain();
    const detail = runtime.getRunDetail("run_host");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({
      generated: "generated:Say hi",
      agent: "Hello from child session.",
      sessionID: "ses_fake1",
    });
    expect(calls.generate[0]).toEqual({
      prompt: "Say hi",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    });
    expect(calls.create[0]).toMatchObject({
      title: "Durflow run_host step 1",
      agent: "build",
      location: { directory },
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    });
    expect(calls.prompt[0]).toMatchObject({ sessionID: "ses_fake1", text: "Do the work", delivery: "steer" });
    expect(calls.prompt[0].id).toMatch(/^msg_[0-9a-f]{26}$/);
    expect(detail.operations.map((op) => [op.kind, op.name, op.status])).toEqual([
      ["generate", "generate", "completed"],
      ["agent", "worker", "completed"],
    ]);
    await runtime.close();
  });
});
