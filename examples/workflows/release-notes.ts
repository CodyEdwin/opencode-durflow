// Approval-gated release notes: durable step -> model draft -> human approval
// -> durable timer -> announcement. The timer survives restarts, and the draft
// is memoized so it is never regenerated on replay.
export default {
  name: "example/release-notes",
  description: "Draft release notes with your OpenCode model, wait for approval, sleep durably, then publish",
  inputExample: { version: "1.2.3", changes: "Durable timers, crash recovery, new dashboard" },
  async handler(ctx, input) {
    const version = typeof input?.version === "string" && input.version.trim() ? input.version.trim() : "0.0.0";
    const changes = await ctx.step("normalize-changes", () =>
      String(input?.changes ?? "No changes provided").trim().slice(0, 4000),
    );

    const draft = await ctx.generate({
      prompt: `Write three concise release-note bullets for version ${version}. Changes:\n${changes}`,
      system: "You are a precise technical writer. Return only the bullets.",
      stepName: "draft-release-notes",
    });

    const decision = await ctx.signal("approval", { description: `Publish release notes for ${version}?` });
    if (!decision?.approved) {
      return { published: false, version, draft: draft.text, reason: decision?.note ?? "Rejected" };
    }

    ctx.log("Approved; waiting before announcement", { version, approver: decision.approver ?? null });
    const wakeAt = await ctx.sleep(2_000);
    return {
      published: true,
      version,
      draft: draft.text,
      approvedBy: typeof decision.approver === "string" ? decision.approver : null,
      announcedAt: new Date(wakeAt).toISOString(),
    };
  },
};
