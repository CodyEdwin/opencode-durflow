// Launch an opencode-lifecycle Autopilot run from a durable Durflow workflow
// and wait for it. Requires opencode-lifecycle >= 0.3.0 alongside Durflow.
// Both ctx.lifecycle.start and ctx.lifecycle.wait are durable: a crash or
// retry reuses the checkpointed session/run instead of starting a duplicate.
export default {
  name: "example/lifecycle-run",
  description: "Start an opencode-lifecycle run for a goal and durably wait for its result",
  inputExample: {
    goal: "Add a short CONTRIBUTING section describing the test command",
    target: "implemented",
    autonomy: "autopilot",
    timeoutMs: 21600000,
    pollIntervalMs: 1000,
  },
  async handler(ctx, input) {
    const goal =
      typeof input?.goal === "string" && input.goal.trim()
        ? input.goal.trim()
        : "Inspect this project and report its structure in one sentence.";
    const target = input?.target === "released" || input?.target === "operated" ? input.target : "implemented";
    const autonomy = input?.autonomy === "guided" ? "guided" : "autopilot";
    const started = await ctx.lifecycle.start({
      goal,
      target,
      autonomy,
      title: typeof input?.title === "string" ? input.title : undefined,
    });
    ctx.log("Lifecycle run started", { lifecycleRunId: started.runId, sessionID: started.sessionID, existing: started.existing });
    await ctx.sleep(500); // durable pacing before polling
    const waited = await ctx.lifecycle.wait(started.runId, {
      pollIntervalMs: typeof input?.pollIntervalMs === "number" ? input.pollIntervalMs : 1000,
      timeoutMs: typeof input?.timeoutMs === "number" ? input.timeoutMs : 6 * 60 * 60 * 1000,
    });
    return {
      lifecycleRunId: started.runId,
      sessionID: started.sessionID,
      status: waited.detail.summary.status,
      phase: waited.detail.summary.phase,
      timedOut: waited.timedOut,
      progress: waited.detail.summary.progress,
      artifacts: Object.keys(waited.detail.artifacts),
    };
  },
};
