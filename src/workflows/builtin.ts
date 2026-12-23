import type { WorkflowDefinition } from "./types.js";

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" ? (value as Record<string, any>) : {};
}

/**
 * Built-in demo workflows registered by default. They exercise every
 * primitive (steps, timers, signals/approvals, OpenCode Go generation and
 * full OpenCode agent sessions) and make the dashboard useful immediately.
 */
export function builtinWorkflows(): WorkflowDefinition[] {
  const echo: WorkflowDefinition = {
    name: "durflow/echo",
    description: "Durable step demo: echoes a message with its length.",
    inputExample: { message: "Hello from Durflow" },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const message = typeof data.message === "string" && data.message ? data.message : "Hello from Durflow";
      const result = await ctx.step("echo", async () => ({ message, length: message.length }));
      ctx.log("Echo step completed", { length: result.length });
      return result;
    },
  };

  const approval: WorkflowDefinition = {
    name: "durflow/approval",
    description: "Human-in-the-loop demo: waits for an `approval` signal, then returns the decision.",
    inputExample: { request: "Deploy release 1.2.3 to production", risk: "medium" },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const request = typeof data.request === "string" ? data.request : "Approve this request";
      ctx.log("Waiting for human approval", { request, risk: data.risk ?? "unknown" });
      const decision = await ctx.signal<{
        approved?: boolean;
        approver?: string;
        note?: string;
        reason?: string;
      }>("approval", { description: request });
      const approved = decision?.approved === true || (decision as any)?.decision === "approve";
      return {
        approved,
        request,
        approver: typeof decision?.approver === "string" ? decision.approver : null,
        note: typeof decision?.note === "string" ? decision.note : typeof decision?.reason === "string" ? decision.reason : null,
      };
    },
  };

  const timer: WorkflowDefinition = {
    name: "durflow/timer",
    description: "Durable timer demo: sleeps for N seconds (durable across restarts), then returns the wake time.",
    inputExample: { seconds: 5, message: "Timer finished" },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const rawSeconds = typeof data.seconds === "number" && Number.isFinite(data.seconds) ? data.seconds : 5;
      const seconds = Math.max(1, Math.min(3600, rawSeconds));
      const message = typeof data.message === "string" ? data.message : "Timer finished";
      const sleeps = await ctx.step("plan timer", async () => ({ ms: Math.round(seconds * 1000) }));
      ctx.log(`Sleeping for ${seconds}s`, { wakeAt: new Date(Date.now() + sleeps.ms).toISOString() });
      const wakeAt = await ctx.sleep(sleeps.ms);
      return { sleptMs: sleeps.ms, wokeAt: new Date(wakeAt).toISOString(), message };
    },
  };

  const generate: WorkflowDefinition = {
    name: "durflow/generate",
    description: "Model step demo: calls OpenCode's configured model (e.g. OpenCode Go) through ctx.generate.",
    inputExample: { prompt: "Explain durable execution in one sentence." },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const prompt = typeof data.prompt === "string" && data.prompt.trim() ? data.prompt : "Say hello from Durflow in one sentence.";
      const system = typeof data.system === "string" ? data.system : undefined;
      const model = typeof data.model === "string" ? data.model : undefined;
      const result = await ctx.generate({ prompt, system, model });
      return { text: result.text, model: result.model ?? null };
    },
  };

  const agent: WorkflowDefinition = {
    name: "durflow/agent",
    description:
      "Agent step demo: runs a full OpenCode agent session (tools, permissions, OpenCode Go model) and returns its final answer.",
    inputExample: { prompt: "Reply with exactly: Durflow ready", agent: "general" },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const prompt = typeof data.prompt === "string" && data.prompt.trim() ? data.prompt : "Reply with exactly: Durflow ready";
      const result = await ctx.agent({
        prompt,
        agent: typeof data.agent === "string" ? data.agent : undefined,
        model: typeof data.model === "string" ? data.model : undefined,
        permissions: Array.isArray(data.permissions) ? data.permissions : undefined,
      });
      return {
        text: result.text,
        sessionID: result.sessionID,
        agent: result.agent ?? null,
        model: result.model ?? null,
        usage: result.usage ?? null,
      };
    },
  };

  const approvalAgent: WorkflowDefinition = {
    name: "durflow/approval-agent",
    description: "Approval-gated agent demo: waits for an `approval` signal, then runs an OpenCode agent step.",
    inputExample: {
      request: "Approve generating a release announcement",
      prompt: "Write a one-sentence release announcement for version 1.2.3.",
    },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const request = typeof data.request === "string" ? data.request : "Approve running the agent";
      const decision = await ctx.signal<{ approved?: boolean; approver?: string; note?: string; reason?: string }>("approval", {
        description: request,
      });
      const approved = decision?.approved === true || (decision as any)?.decision === "approve";
      if (!approved) {
        return { approved: false, text: null, note: typeof decision?.note === "string" ? decision.note : typeof decision?.reason === "string" ? decision.reason : null };
      }
      const prompt =
        typeof data.prompt === "string" && data.prompt.trim()
          ? data.prompt
          : "Summarize what just happened in one short sentence.";
      const result = await ctx.agent({
        prompt,
        agent: typeof data.agent === "string" ? data.agent : undefined,
        model: typeof data.model === "string" ? data.model : undefined,
        permissions: Array.isArray(data.permissions) ? data.permissions : undefined,
        title: `Durflow approval-agent ${ctx.run.id}`,
      });
      return {
        approved: true,
        approver: typeof decision?.approver === "string" ? decision.approver : null,
        text: result.text,
        sessionID: result.sessionID,
        model: result.model ?? null,
      };
    },
  };

  const lifecycleRun: WorkflowDefinition = {
    name: "durflow/lifecycle-run",
    description:
      "opencode-lifecycle bridge: starts an autonomous Lifecycle run (Plan → Build → Verify → Review → Release) in a background OpenCode session and durably waits for it (requires opencode-lifecycle >= 0.3.0).",
    inputExample: {
      goal: "Add a README section describing the CLI",
      target: "implemented",
      autonomy: "autopilot",
      timeoutMs: 21600000,
      pollIntervalMs: 1000,
    },
    builtIn: true,
    async handler(ctx, input) {
      const data = asRecord(input);
      const goal = typeof data.goal === "string" && data.goal.trim() ? data.goal.trim() : "Inspect this project and report its structure in one sentence.";
      const target = data.target === "released" || data.target === "operated" || data.target === "implemented" ? data.target : "implemented";
      const autonomy = data.autonomy === "guided" ? "guided" : "autopilot";
      const started = await ctx.lifecycle.start({
        goal,
        target,
        autonomy,
        title: typeof data.title === "string" ? data.title : undefined,
      });
      ctx.log("Lifecycle run started", { lifecycleRunId: started.runId, sessionID: started.sessionID, existing: started.existing });
      const waited = await ctx.lifecycle.wait(started.runId, {
        pollIntervalMs: typeof data.pollIntervalMs === "number" ? data.pollIntervalMs : undefined,
        timeoutMs: typeof data.timeoutMs === "number" ? data.timeoutMs : undefined,
      });
      return {
        lifecycleRunId: started.runId,
        sessionID: started.sessionID,
        status: waited.detail.summary.status,
        phase: waited.detail.summary.phase,
        timedOut: waited.timedOut,
        title: waited.detail.summary.title,
        goal: waited.detail.run.goal,
        progress: waited.detail.summary.progress,
        artifacts: Object.keys(waited.detail.artifacts),
      };
    },
  };

  return [echo, approval, timer, generate, agent, approvalAgent, lifecycleRun];
}
