import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtinWorkflows } from "../src/workflows/builtin.js";
import { importWorkflowFile, loadWorkflowFiles, loadWorkflowSet } from "../src/workflows/loader.js";
import { defineWorkflow, isWorkflowDefinition } from "../src/workflows/types.js";
import { createTestRuntime, tempDir } from "./helpers.js";

function writeFile(dir: string, rel: string, content: string): string {
  const full = join(dir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

describe("workflow loader", () => {
  test("discovers .ts/.js workflow modules, supports export shapes and sets metadata", async () => {
    const dir = tempDir();
    writeFile(
      dir,
      "alpha.ts",
      `export default {
        name: "alpha/ts-default",
        description: "TypeScript default export",
        inputExample: { x: 1 },
        async handler(ctx, input) { return { x: input.x }; },
      };`,
    );
    writeFile(
      dir,
      "nested/beta.js",
      `export const workflows = [
        { name: "beta/one", description: "first", handler: () => 1 },
        { name: "beta/two", description: "second", async handler(ctx) { return 2; } },
      ];`,
    );
    writeFile(
      dir,
      "nested/deeper/gamma.mjs",
      `export default [
        { name: "gamma/array", handler: () => "g" },
      ];`,
    );
    writeFile(
      dir,
      "wrapped.js",
      `export default { workflows: [{ name: "wrapped/object", description: "wrapped", handler: () => "w" }] };`,
    );
    // Ignored files / directories
    writeFile(dir, "_helper.ts", `export default { name: "ignored/underscore", handler: () => 1 };`);
    writeFile(dir, ".hidden.js", `export default { name: "ignored/hidden", handler: () => 1 };`);
    writeFile(dir, "types.d.ts", `declare const x: number;`);
    writeFile(dir, "notes.md", `# not a workflow`);
    writeFile(dir, "node_modules/pkg/index.js", `export default { name: "ignored/node-modules", handler: () => 1 };`);

    const result = await loadWorkflowFiles(dir);
    expect(result.errors).toEqual([]);
    expect(result.definitions.map((def) => def.name).sort()).toEqual([
      "alpha/ts-default",
      "beta/one",
      "beta/two",
      "gamma/array",
      "wrapped/object",
    ]);
    const alpha = result.definitions.find((def) => def.name === "alpha/ts-default")!;
    expect(alpha.description).toBe("TypeScript default export");
    expect(alpha.inputExample).toEqual({ x: 1 });
    expect(alpha.builtIn).toBe(false);
    expect(alpha.source).toBe(join(dir, "alpha.ts"));
    expect(result.files).toHaveLength(4);
    expect(await alpha.handler({} as any, { x: 42 })).toEqual({ x: 42 });
    const betaTwo = result.definitions.find((def) => def.name === "beta/two")!;
    expect(await betaTwo.handler({} as any, null)).toBe(2);
  });

  test("reloads edited workflow files and picks up newly added files", async () => {
    const dir = tempDir();
    const file = writeFile(
      dir,
      "dynamic.ts",
      `export default { name: "dynamic/flow", description: "v1", async handler() { return 1; } };`,
    );
    let first = await loadWorkflowFiles(dir);
    expect(first.definitions.map((def) => [def.name, def.description])).toEqual([["dynamic/flow", "v1"]]);
    expect(await first.definitions[0].handler({} as any, null)).toBe(1);

    writeFileSync(file, `export default { name: "dynamic/flow", description: "v2", async handler() { return 2; } };`, "utf8");
    writeFile(dir, "extra.js", `export default { name: "dynamic/extra", handler: () => 3 };`);
    const second = await loadWorkflowFiles(dir);
    expect(second.errors).toEqual([]);
    const flow = second.definitions.find((def) => def.name === "dynamic/flow")!;
    expect(flow.description).toBe("v2");
    expect(await flow.handler({} as any, null)).toBe(2);
    expect(second.definitions.some((def) => def.name === "dynamic/extra")).toBe(true);
  });

  test("collects errors per file without blocking valid workflows", async () => {
    const dir = tempDir();
    writeFile(dir, "good.ts", `export default { name: "good/one", handler: () => "ok" };`);
    writeFile(dir, "syntax.js", `export default { name: "bad/syntax", handler: () => {`);
    writeFile(dir, "throws.js", `throw new Error("module exploded");`);
    writeFile(dir, "empty.js", `export const nothing = 123;`);
    writeFile(dir, "bad-shape.js", `export default { description: "no name or handler" };`);
    writeFile(dir, "dup-a.js", `export default { name: "dup/name", handler: () => "a" };`);
    writeFile(dir, "dup-b.js", `export default { name: "dup/name", handler: () => "b" };`);
    const result = await loadWorkflowFiles(dir);
    expect(result.definitions.map((def) => def.name).sort()).toEqual(["dup/name", "good/one"]);
    const messages = result.errors.map((item) => `${item.file.split("/").pop()}: ${item.error}`);
    expect(messages.length).toBeGreaterThanOrEqual(5);
    expect(messages.some((line) => line.startsWith("syntax.js:"))).toBe(true);
    expect(messages.some((line) => line.startsWith("throws.js:") && line.includes("module exploded"))).toBe(true);
    expect(messages.some((line) => line.startsWith("empty.js:") && line.includes("No workflow export"))).toBe(true);
    expect(messages.some((line) => line.startsWith("bad-shape.js:"))).toBe(true);
    expect(messages.some((line) => line.startsWith("dup-b.js:") && line.includes("Duplicate workflow name"))).toBe(true);
  });

  test("importWorkflowFile reports missing exports and missing directories yield empty results", async () => {
    const dir = tempDir();
    const empty = await loadWorkflowFiles(join(dir, "does-not-exist"));
    expect(empty).toEqual({ definitions: [], errors: [], files: [] });

    const file = writeFile(dir, "none.js", `export const answer = 42;`);
    const imported = await importWorkflowFile(file);
    expect(imported.definitions).toEqual([]);
    expect(imported.errors).toHaveLength(1);
    expect(imported.errors[0].error).toContain("No workflow export found");
  });

  test("loadWorkflowSet merges built-ins, allows user overrides and counts correctly", async () => {
    const dir = tempDir();
    writeFile(dir, "custom.ts", `export default { name: "custom/flow", description: "mine", handler: () => "custom" };`);
    writeFile(dir, "override.js", `export default { name: "durflow/echo", description: "overridden echo", handler: () => "override" };`);

    const withBuiltins = await loadWorkflowSet({ workflowsDir: dir, includeBuiltins: true });
    expect(withBuiltins.errors).toEqual([]);
    expect(withBuiltins.builtinCount).toBe(7);
    expect(withBuiltins.userCount).toBe(2);
    expect(withBuiltins.definitions).toHaveLength(8);
    const echo = withBuiltins.definitions.find((def) => def.name === "durflow/echo")!;
    expect(echo.description).toBe("overridden echo");
    expect(echo.builtIn).toBe(false);
    expect(echo.source).toBe(join(dir, "override.js"));
    expect(await echo.handler({} as any, null)).toBe("override");

    const withoutBuiltins = await loadWorkflowSet({ workflowsDir: dir, includeBuiltins: false });
    expect(withoutBuiltins.builtinCount).toBe(0);
    expect(withoutBuiltins.definitions.map((def) => def.name).sort()).toEqual(["custom/flow", "durflow/echo"]);
  });

  test("defineWorkflow creates a valid definition and isWorkflowDefinition guards shapes", () => {
    const definition = defineWorkflow({
      name: "demo/defined",
      description: "defined via helper",
      inputExample: { a: 1 },
      handler: (_ctx, input) => input,
    });
    expect(definition.name).toBe("demo/defined");
    expect(definition.description).toBe("defined via helper");
    expect(definition.inputExample).toEqual({ a: 1 });
    expect(isWorkflowDefinition(definition)).toBe(true);
    expect(isWorkflowDefinition({ name: "x" })).toBe(false);
    expect(isWorkflowDefinition({ handler: () => 1 })).toBe(false);
    expect(isWorkflowDefinition(null)).toBe(false);
  });
});

describe("built-in workflows", () => {
  test("all built-ins are valid and described", () => {
    const definitions = builtinWorkflows();
    expect(definitions.map((def) => def.name)).toEqual([
      "durflow/echo",
      "durflow/approval",
      "durflow/timer",
      "durflow/generate",
      "durflow/agent",
      "durflow/approval-agent",
      "durflow/lifecycle-run",
    ]);
    for (const def of definitions) {
      expect(isWorkflowDefinition(def)).toBe(true);
      expect(def.builtIn).toBe(true);
      expect(typeof def.description).toBe("string");
      expect(def.inputExample).toBeDefined();
    }
  });

  test("durflow/echo runs a durable step and logs", async () => {
    const env = createTestRuntime();
    env.runtime.replaceWorkflows(builtinWorkflows());
    env.runtime.createRun({ workflow: "durflow/echo", id: "run_echo", input: { message: "hello" } });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_echo");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ message: "hello", length: 5 });
    expect(detail.operations[0]).toMatchObject({ kind: "step", name: "echo", status: "completed" });
    expect(detail.events.some((event) => event.type === "log")).toBe(true);
    env.runtime.createRun({ workflow: "durflow/echo", id: "run_echo_default" });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_echo_default")?.output).toEqual({ message: "Hello from Durflow", length: 18 });
    await env.runtime.close();
  });

  test("durflow/approval waits for an approval signal and handles approve/reject payloads", async () => {
    const env = createTestRuntime();
    env.runtime.replaceWorkflows(builtinWorkflows());
    env.runtime.createRun({ workflow: "durflow/approval", id: "run_approval", input: { request: "Ship it", risk: "low" } });
    await env.runtime.drain();
    let detail = env.runtime.getRunDetail("run_approval");
    expect(detail.run.status).toBe("waiting");
    expect(detail.run.waitingFor).toEqual({ kind: "signal", name: "approval", description: "Ship it" });
    env.runtime.sendSignal("run_approval", "approval", { approved: true, approver: "alice", note: "lgtm" });
    await env.runtime.drain();
    detail = env.runtime.getRunDetail("run_approval");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ approved: true, request: "Ship it", approver: "alice", note: "lgtm" });

    env.runtime.createRun({ workflow: "durflow/approval", id: "run_approval_reject" });
    await env.runtime.drain();
    env.runtime.sendSignal("run_approval_reject", "approval", { decision: "reject", reason: "not now" });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_approval_reject")?.output).toEqual({
      approved: false,
      request: "Approve this request",
      approver: null,
      note: "not now",
    });
    await env.runtime.close();
  });

  test("durflow/timer uses a durable sleep with a clamped duration", async () => {
    const env = createTestRuntime();
    env.runtime.replaceWorkflows(builtinWorkflows());
    const start = env.clock.time;
    env.runtime.createRun({ workflow: "durflow/timer", id: "run_timer_builtin", input: { seconds: 0.01, message: "wake" } });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_timer_builtin")?.status).toBe("waiting");
    expect(env.runtime.getRunDetail("run_timer_builtin").run.waitingFor).toEqual({
      kind: "timer",
      dueAt: start + 1000,
      seq: 1,
    });
    env.clock.advance(1000);
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_timer_builtin");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({
      sleptMs: 1000,
      wokeAt: new Date(start + 1000).toISOString(),
      message: "wake",
    });
    await env.runtime.close();
  });

  test("durflow/generate and durflow/agent use the OpenCode host", async () => {
    const env = createTestRuntime();
    env.runtime.replaceWorkflows(builtinWorkflows());
    env.host.generateImpl = (request) => ({ text: `model:${request.prompt}` });
    env.runtime.createRun({ workflow: "durflow/generate", id: "run_gen_builtin", input: { prompt: "hello" } });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_gen_builtin")?.output).toEqual({
      text: "model:hello",
      model: "opencode-go/deepseek-v4.1-flash",
    });

    env.runtime.createRun({
      workflow: "durflow/agent",
      id: "run_agent_builtin",
      input: { prompt: "Reply with OK", agent: "build" },
    });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_agent_builtin");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toMatchObject({
      text: "agent reply: Reply with OK",
      sessionID: "ses_0001",
      agent: "build",
      model: "opencode-go/deepseek-v4.1-flash",
      usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
    });
    expect(env.host.createCalls[0]).toMatchObject({ agent: "build" });
    await env.runtime.close();
  });

  test("durflow/approval-agent gates the agent step behind an approval signal", async () => {
    const env = createTestRuntime();
    env.runtime.replaceWorkflows(builtinWorkflows());
    env.runtime.createRun({
      workflow: "durflow/approval-agent",
      id: "run_aa_reject",
      input: { request: "Write announcement", prompt: "Write it" },
    });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_aa_reject")?.status).toBe("waiting");
    env.runtime.sendSignal("run_aa_reject", "approval", { approved: false, note: "no thanks" });
    await env.runtime.drain();
    expect(env.runtime.getRun("run_aa_reject")?.output).toEqual({ approved: false, text: null, note: "no thanks" });
    expect(env.host.createCalls).toHaveLength(0);

    env.runtime.createRun({
      workflow: "durflow/approval-agent",
      id: "run_aa_approve",
      input: { request: "Write announcement", prompt: "Write it" },
    });
    await env.runtime.drain();
    env.runtime.sendSignal("run_aa_approve", "approval", { approved: true, approver: "bob" });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_aa_approve");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({
      approved: true,
      approver: "bob",
      text: "agent reply: Write it",
      sessionID: "ses_0001",
      model: "opencode-go/deepseek-v4.1-flash",
    });
    expect(env.host.createCalls[0]).toMatchObject({ title: "Durflow approval-agent run_aa_approve" });
    await env.runtime.close();
  });
});


describe("example workflows", () => {
  test("every workflow under examples/workflows loads cleanly and runs a basic case", async () => {
    const examplesDir = join(import.meta.dir, "..", "examples", "workflows");
    const loaded = await loadWorkflowFiles(examplesDir);
    expect(loaded.errors).toEqual([]);
    expect(loaded.definitions.map((definition) => definition.name).sort()).toEqual([
      "example/approved-agent",
      "example/hello",
      "example/lifecycle-run",
      "example/poll-job",
      "example/release-notes",
    ]);
    for (const definition of loaded.definitions) {
      expect(typeof definition.handler).toBe("function");
      expect(definition.description && definition.description.length > 10).toBe(true);
      expect(definition.inputExample).toBeDefined();
    }

    const env = createTestRuntime();
    env.runtime.replaceWorkflows(loaded.definitions);
    env.runtime.createRun({ workflow: "example/hello", id: "run_example_hello", input: { name: "Ada" } });
    await env.runtime.drain();
    const detail = env.runtime.getRunDetail("run_example_hello");
    expect(detail.run.status).toBe("completed");
    expect(detail.run.output).toEqual({ greeting: "Hello, Ada!" });
    expect(detail.events.some((event) => event.type === "log")).toBe(true);
    await env.runtime.close();
  });
});
