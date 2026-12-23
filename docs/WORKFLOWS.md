# Writing workflows

Durflow workflows are plain TypeScript/JavaScript files in `.opencode/durflow/workflows/` (configurable via `workflowsDir`). They are loaded by the plugin, shown in the dashboard, and executed durably by the runtime.

## File format

Drop a file into `.opencode/durflow/workflows/` (subdirectories up to 3 levels are discovered; files or folders starting with `.` or `_` are ignored; `node_modules`, `dist`, `.git` and `.d.ts` files are skipped).

```ts
// .opencode/durflow/workflows/hello.ts
export default {
  name: "my/hello",
  description: "Greets someone durably",
  inputExample: { name: "World" },
  async handler(ctx, input) {
    const greeting = await ctx.step("build-greeting", () => `Hello, ${input?.name ?? "World"}!`);
    ctx.log("Greeting prepared", { greeting });
    return { greeting };
  },
};
```

No import is required — the default export is enough, which keeps workflow files portable inside `.opencode/` without node_modules. The loader accepts:

- `export default { name, description?, inputExample?, handler }`
- `export const workflows = [ ... ]`
- `export default [ ... ]`
- `export default { workflows: [ ... ] }`
- named/namespace exports whose default export is an object containing `workflows`

If you want TypeScript types in a project that already resolves the package, the library also exports `defineWorkflow`:

```ts
import { defineWorkflow } from "opencode-durflow";

export default defineWorkflow({
  name: "my/typed",
  async handler(ctx, input: { count: number }) {
    return ctx.step("double", () => input.count * 2);
  },
});
```

### Validation and load errors

- `name` must match `^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$`.
- `handler` must be a function.
- Duplicate names within user files are reported as load errors (the first definition wins).
- A user workflow with the same name as a built-in overrides the built-in.
- Broken files (syntax errors, missing exports, invalid definitions) do not stop the plugin or other workflows. Errors are shown by the `durflow` tool (`status`, `workflows`, `reload`), the dashboard banner, and `GET /api/workflows`.

After adding or editing files, reload workflows with the `durflow` tool (`action: "reload"`), `/durflow reload`, the dashboard's **Reload** button, `durflow reload`, or `POST /api/workflows/reload`. Imports are cache-busted with the file mtime and a nonce, so edits are picked up.

### Determinism rule

A workflow handler is **re-executed from the top on every resume** (after a sleep, signal, retry or crash). Therefore:

- Put side effects and I/O inside `ctx.step`, `ctx.generate`, `ctx.agent`, `ctx.sleep` or `ctx.signal`. Those calls are journaled and memoized.
- Never rely on `Date.now()`, `Math.random()`, or external mutable state computed *outside* a step to vary between replay passes. Compute timestamps/random values inside a step (e.g. `ctx.step("prepare", () => ({ preparedAt: Date.now() }))`) so the journaled result is reused.
- Keep the sequence of calls the same for a given run. If code changes such that a different operation kind/name would land on an already-journaled sequence number, the runtime fails the run with `NonDeterminismError` rather than reusing the wrong result.
- Prefer named operations with clear, stable names.

## `ctx` reference

`ctx` is a `WorkflowContext`:

| Member | Description |
| --- | --- |
| `ctx.run` | `{ id, workflow, input, metadata? }` for the current run. |
| `ctx.cancelled` | `true` once cancellation has been requested. |
| `ctx.throwIfCancelled()` | Throws `CancelledError` if cancellation is requested. |
| `ctx.step(name, fn, options?)` | Durable, memoized step. `fn(context)` may be async. See options below. |
| `ctx.generate(options \| prompt)` | Durable model call. Returns `{ text, model?, modelRef? }`. |
| `ctx.agent(options \| prompt)` | Durable OpenCode child-session agent call. Returns `{ text, sessionID, agent?, model?, messageID?, usage? }`. |
| `ctx.sleep(msOrDate)` | Durable timer. `number` is milliseconds from now; `Date` is absolute. Resolves with the wake timestamp (epoch ms). |
| `ctx.signal(name, options?)` | Wait for a named signal. Resolves with the signal payload. |
| `ctx.log(message, data?)` | Append a durable, replay-deduplicated log event to the run timeline. |
| `ctx.lifecycle` | Integration with `opencode-lifecycle`: `start(options)`, `wait(runId, options)`, `list()`, `get(runId)`. See below. |
| `ctx.checkpoint` | Not on `ctx`; available as `checkpoint` in the `step` handler context. |

### `ctx.step(name, handler, options?)`

```ts
const result = await ctx.step(
  "fetch-report",
  async ({ runId, seq, name, attempt, signal, progress, checkpoint }) => {
    if (progress?.cursor) {
      // Resume a long job from the last persisted cursor.
    }
    await checkpoint({ cursor: "page-2" });
    const response = await fetch("https://example.com/report", { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
  {
    retries: 3,            // additional attempts after the first (default 0)
    retryDelayMs: 200,     // delay before the first retry (default 200)
    backoffFactor: 2,      // delay multiplier per retry (default 2)
    maxRetryDelayMs: 30_000,
    timeoutMs: 5_000,      // per-attempt timeout; aborts the attempt's signal
  },
);
```

- `attempt` starts at 1 and increases on every execution of a not-yet-completed step (retry, crash recovery or timeout).
- `progress` is the most recent JSON value persisted by `checkpoint()` in an earlier attempt (or `undefined`).
- `signal` is aborted on timeout, run cancellation, or worker shutdown. Pass it to `fetch` or check `signal.aborted`.
- On failure, the attempt is recorded as a failed operation event and retried after `min(maxRetryDelayMs, retryDelayMs * backoffFactor ** (attempt - 1))`. When retries are exhausted the run fails with the last error.
- Completed step results are memoized in SQLite forever — replay never calls the handler again.

### `ctx.generate`

```ts
const { text, model } = await ctx.generate({
  prompt: "Summarize this changelog in 3 bullets:\n...",
  system: "You are a precise release manager.", // optional
  model: "opencode-go/deepseek-v4.1-flash",     // optional; defaults to the OpenCode default model
  stepName: "summarize-changelog",              // optional operation name
  retries: 2,                                    // default 2
  retryDelayMs: 400,                             // default 400
  timeoutMs: 60_000,                             // optional per-attempt timeout
});
```

- Calls the host's `experimental.generate.text` with your configured OpenCode model. No separate provider API keys are involved.
- `model` accepts `"provider/model"`, `"provider/model#variant"` (variant `default` is ignored) or `{ providerID, id, variant? }`. Omit it to use the default model.
- Returns `{ text, model?, modelRef? }`; `model` is the resolved `"provider/model"` string.

### `ctx.agent`

```ts
const result = await ctx.agent({
  prompt: "Create release-notes.md summarizing the changelog above, then reply with DONE.",
  agent: "general",                 // OpenCode agent id (default "general")
  model: "opencode-go/deepseek-v4.1-flash", // optional; defaults to the default model
  title: "Release notes writer",    // optional child-session title
  permissions: [
    { action: "edit", resource: "*", effect: "allow" },
  ],                                // optional session permission rules
  stepName: "write-release-notes",  // optional operation name
  retries: 1,                       // default 1
  retryDelayMs: 750,                // default 750
  timeoutMs: 600_000,               // optional per-attempt timeout
});
```

- Creates an OpenCode child session in the project directory via `ctx.session.create`, sends the prompt with a deterministic `msg_` message id, waits for the session to go idle, and extracts the last assistant text plus usage.
- Progress is checkpointed (`{ v: 1, sessionID, promptID, promptSent }`). If the worker crashes after creating the session or sending the prompt, the next attempt re-attaches to the same session using the checkpointed `sessionID` and the same `promptID`, so the session is not duplicated and the prompt is not sent twice.
- `result` includes `text`, `sessionID`, `agent`, `model`, `messageID`, and `usage`: `{ inputTokens?, outputTokens?, reasoningTokens?, cost? }`.
- Agent capabilities are governed by the OpenCode agent you choose and any `permissions` rules passed. To allow autonomous edits/tools in a background run, pass an appropriate agent and/or permission rules (e.g. `[{ action: "*", resource: "*", effect: "allow" }]`).
- Consider wrapping agent steps in a human approval signal when the agent can make impactful changes.

### Watching agent work live

Every `ctx.agent` call runs in an OpenCode child session whose chat log can be watched while it works (and inspected afterwards):

- Durflow polls the session context while waiting and journals bounded snapshots (`transcripts` table), so `GET /api/runs/:runId/transcript` returns live reasoning, text, tool calls, inputs/outputs/errors and usage. The dashboard's run detail **Agent activity** tab renders it as a chat log with a LIVE badge and auto-follow; operations of kind `agent` and `lifecycle` have **● Watch live / View chat** buttons.
- `durflow` tool `action: "transcript"` (`runId`, optional `sessionID`/`limit`), `/durflow transcript <runId> [sessionID]`, and `durflow transcript <runId> [--session <id>] [--limit <n>] [--json]` return the same chat log as text/JSON.
- Lifecycle runs (including `ctx.lifecycle.start` sessions and `durflow/lifecycle-run` workflow sessions) are viewable the same way: the Lifecycle detail page streams the bound session, `GET /api/lifecycle/runs/:id/transcript`, `durflow lifecycle-transcript <lcRunId>` (CLI), tool `transcript` with `lifecycleRunId`, and `/durflow lifecycle-transcript <lcRunId>`.
- Long sessions are bounded (latest 200 messages / ~600 KB / 12 KB per part/output; tool outputs capped with `truncated` flags); snapshots are observability-only and never change workflow results or replay determinism.

### `ctx.sleep`

```ts
const wokeAt = await ctx.sleep(30_000);       // 30 seconds from now
await ctx.sleep(new Date("2027-01-01T00:00:00Z")); // exact date
```

Timers are persisted with an absolute `wakeAt`; restarts and downtime do not reset the countdown. `ctx.sleep(0)` and past dates complete immediately.

### `ctx.signal`

```ts
type Approval = { approved: boolean; approver?: string; note?: string };

const decision = await ctx.signal<Approval>("approval", {
  description: "Approve deploying v1 to production?",
});
if (!decision.approved) return { deployed: false };
```

- The description is shown in the dashboard and status output while waiting.
- Deliver signals via:
  - Dashboard run detail: **Approve** / **Reject** buttons for `approval` signals, or the custom signal form.
  - Tool: `{ "action": "signal", "runId": "...", "name": "approval", "payload": { "approved": true } }`.
  - Command: `/durflow signal <runId> approval {"approved":true}`.
  - CLI: `durflow signal <runId> approval --payload '{"approved":true}'`.
  - API: `POST /api/runs/:id/signal` with `{ "name": "approval", "payload": { ... } }`.
- Signals sent before the workflow reaches `ctx.signal` are queued and consumed in order; multiple signals with the same name are consumed one per `ctx.signal` call.

### Logs

`ctx.log(message, data?)` adds a `log` event to the timeline. It is deduplicated on replay, so calling it at the same sequence point after resuming does not create duplicate entries.

### `ctx.lifecycle` (opencode-lifecycle integration)

`ctx.lifecycle` connects durable workflows to the [`opencode-lifecycle`](https://github.com/CodyEdwin/opencode-lifecycle) plugin. Starting a run requires `opencode-lifecycle >= 0.3.0` loaded in the same OpenCode process (its `opencode-lifecycle` RPC contract); reading runs works read-only from disk for 0.2.0+.

```ts
const started = await ctx.lifecycle.start({
  goal: "Add a README section describing the CLI flags",
  target: "implemented",   // "implemented" | "released" | "operated" (default released)
  autonomy: "autopilot",   // "autopilot" | "guided" (default autopilot)
  title: "README update",  // optional; session title becomes "Lifecycle: README update"
});
// started: { runId, sessionID, run: LifecycleRunSummary, message, existing }

const waited = await ctx.lifecycle.wait(started.runId, {
  pollIntervalMs: 1000,       // default 1000ms (clamped 10..60000)
  timeoutMs: 6 * 60 * 60 * 1000, // default 6h; 0 disables the timeout
  stopOn: ["done", "abandoned", "blocked"], // default stop statuses
});
// waited: { detail: { run, summary, artifacts }, timedOut }
```

- `start` is a durable operation (kind `lifecycle`, name `lifecycle.start`). It creates a background OpenCode session (agent `lifecycle-autopilot` for autopilot; none passed for guided so the lifecycle plugin selects the phase agent), checkpoints `sessionID`, calls the lifecycle RPC `start`, and checkpoints `runId`. If the worker crashes/retries, the checkpointed session is reused and the idempotent lifecycle start returns the existing run instead of creating a duplicate.
- `wait` is a durable polling operation (kind `lifecycle`, name `lifecycle.wait`). It checkpoints start time and last status/phase, reads the run's `state.json` on each poll, sleeps with an abortable real timer, respects run cancellation/worker stop, and returns when the status matches `stopOn` or the timeout elapses (`timedOut: true` with the current detail). It fails with `lifecycle_not_found` if the run disappears and `lifecycle_unavailable` if the lifecycle integration is not configured.
- `list()` returns `LifecycleRunSummary[]` and `get(runId)` returns `{ run, summary, artifacts } | undefined`; both are direct (non-journaled) reads that are safe to repeat.
- A missing RPC/lifecycle plugin fails `start`/`wait` with `lifecycle_unavailable`; it never hangs or silently succeeds. Typical errors: `lifecycle_unavailable`, `lifecycle_invalid`, `lifecycle_conflict`, `lifecycle_not_found`.

The built-in `durflow/lifecycle-run` workflow wraps these primitives:

```json
{ "goal": "Add a README section describing the CLI", "target": "implemented", "autonomy": "autopilot", "timeoutMs": 21600000, "pollIntervalMs": 1000 }
```

It returns `{ lifecycleRunId, sessionID, status, phase, timedOut, title, goal, progress, artifacts }`.

## Patterns

### Human approval gate before an agent

```ts
export default {
  name: "my/approved-agent",
  description: "Ask a human, then let an agent do the work",
  async handler(ctx, input) {
    const decision = await ctx.signal("approval", { description: "Run the agent?" });
    if (!decision?.approved) return { skipped: true, reason: decision?.note ?? "rejected" };

    const draft = await ctx.generate({ prompt: `Outline a plan for: ${input?.goal}` });
    const result = await ctx.agent({
      prompt: `Execute this plan:\n${draft.text}\nGoal: ${input?.goal}`,
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    return { text: result.text, sessionID: result.sessionID, usage: result.usage };
  },
};
```

### Long-running loop with durable checkpoints

```ts
export default {
  name: "my/poll-job",
  async handler(ctx, input) {
    let cursor = 0;
    for (let page = 0; page < 10; page += 1) {
      const result = await ctx.step(`page-${page}`, async ({ progress, checkpoint, signal }) => {
        const start = progress?.cursor ?? 0;
        await checkpoint({ cursor: start });
        const response = await fetch(`${input.url}?cursor=${start}`, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }, { retries: 4, retryDelayMs: 500, timeoutMs: 10_000 });
      cursor = result.nextCursor ?? cursor;
      ctx.log(`Processed page ${page}`, { cursor });
      if (result.done) break;
    }
    return { cursor };
  },
};
```

### Reusable helper module

Helper files placed outside the workflows directory's scanned pattern are not loaded as workflows. Put shared helpers in `.opencode/durflow/workflows/_shared.ts` (the leading `_` excludes it from discovery) and import it from workflow files:

```ts
// .opencode/durflow/workflows/_shared.ts
export const approvalSignal = "approval";

// .opencode/durflow/workflows/deploy.ts
import { approvalSignal } from "./_shared.js"; // use the .js extension for TS ESM imports
```

## Built-in workflows

Seven demo workflows are registered unless `builtinWorkflows` is `false` in `.opencode/durflow.json`:

| Name | Input example | Behavior |
| --- | --- | --- |
| `durflow/echo` | `{"message":"Hello from Durflow"}` | `ctx.step("echo")` returns `{ message, length }`. |
| `durflow/approval` | `{"request":"Deploy v1","risk":"medium"}` | Waits for `approval` signal; returns `{ approved, request, approver, note }`. |
| `durflow/timer` | `{"seconds":5,"message":"Timer finished"}` | Plans timer in a step, sleeps `seconds` (1–3600), returns `{ sleptMs, wokeAt, message }`. |
| `durflow/generate` | `{"prompt":"Explain durable execution in one sentence.","system":"...","model":"provider/model"}` | Calls `ctx.generate`, returns `{ text, model }`. |
| `durflow/agent` | `{"prompt":"Reply with exactly: Durflow ready","agent":"general","permissions":[...]}` | Runs an agent step, returns `{ text, sessionID, agent, model, usage }`. |
| `durflow/approval-agent` | `{"request":"Approve...","prompt":"Write..."}` | Waits for `approval`; on approval runs an agent and returns `{ approved, approver, text, sessionID, model }`. |
| `durflow/lifecycle-run` | `{"goal":"Add a README section","target":"implemented","autonomy":"autopilot","timeoutMs":21600000,"pollIntervalMs":1000}` | Starts an `opencode-lifecycle` run via `ctx.lifecycle.start`, durably waits via `ctx.lifecycle.wait`, returns status/phase/progress/artifacts (requires lifecycle >= 0.3.0). |

You can copy the examples in [`examples/workflows/`](../examples/workflows/) as starting points.
