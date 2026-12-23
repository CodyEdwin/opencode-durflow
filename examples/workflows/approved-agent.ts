// Human-in-the-loop agent: wait for approval, then let an OpenCode agent run
// with tools. The child session and prompt id are checkpointed, so a crash
// re-attaches to the same session instead of starting over.
// Watch it work live: open the run's "Agent activity" tab in the Durflow
// dashboard (or `durflow transcript <runId>`) to stream thinking, text and
// tool calls while the agent runs.
export default {
  name: "example/approved-agent",
  description: "Ask for approval, then run an autonomous OpenCode agent that can use tools",
  inputExample: {
    request: "Approve creating a release announcement file?",
    goal: "Create announcement.md describing Durflow in two sentences, then reply with DONE.",
  },
  async handler(ctx, input) {
    const decision = await ctx.signal("approval", {
      description: typeof input?.request === "string" ? input.request : "Approve running the agent?",
    });
    if (!decision?.approved) return { approved: false, skipped: true };

    const goal = typeof input?.goal === "string" && input.goal.trim() ? input.goal.trim() : "Reply with DONE.";
    const outline = await ctx.generate({
      prompt: `Rewrite this goal as a short checklist for an autonomous coding agent:\n${goal}`,
      stepName: "plan-agent-task",
    });

    const result = await ctx.agent({
      prompt: `${outline.text}\n\nGoal: ${goal}`,
      agent: typeof input?.agent === "string" ? input.agent : "general",
      permissions: Array.isArray(input?.permissions) ? input.permissions : [{ action: "*", resource: "*", effect: "allow" }],
      title: `Durflow example agent (${ctx.run.id})`,
      stepName: "run-approved-agent",
    });

    return {
      approved: true,
      approver: typeof decision.approver === "string" ? decision.approver : null,
      text: result.text,
      sessionID: result.sessionID,
      usage: result.usage ?? null,
    };
  },
};
