// Copy this file into .opencode/durflow/workflows/ (or point workflowsDir at
// this examples/workflows folder) and reload workflows.
export default {
  name: "example/hello",
  description: "Minimal durable step: greets someone and records a log event",
  inputExample: { name: "World" },
  async handler(ctx, input) {
    const name = typeof input?.name === "string" && input.name.trim() ? input.name.trim() : "World";
    const greeting = await ctx.step("build-greeting", () => `Hello, ${name}!`);
    ctx.log("Greeting prepared", { name });
    return { greeting };
  },
};
