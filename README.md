# Durflow — durable execution for AI agents, built into OpenCode

Durflow (`opencode-durflow`) is a **Temporal-style durable execution runtime for AI agents** that runs inside [OpenCode](https://opencode.ai) as a V2 plugin. It writes every step, signal and event to a local SQLite journal, replays workflows deterministically after a crash, retries failed or timed-out steps, waits on durable timers and human approvals, and gives you a Temporal-inspired web dashboard, a CLI and an HTTP API.

It has **zero runtime dependencies** (Node/Bun built-ins only: `node:sqlite`, `node:http`, `fetch`). Model and agent work runs through your **already-configured OpenCode providers** — including **OpenCode Go** — so there are no separate API keys to manage.

```
Workflow-as-code (.opencode/durflow/workflows/*.ts)
        │  defineWorkflow / plain export default { name, handler(ctx, input) }
        ▼
┌──────────────────────── Durflow plugin (in OpenCode) ────────────────────────┐
│  DuraflowRuntime: scheduler · leases · heartbeat · recovery · replay          │
│    ctx.step · ctx.generate · ctx.agent · ctx.sleep · ctx.signal · ctx.log     │
│  SQLite journal (.opencode/durflow/durflow.db): runs, operations, signals,    │
│  events                                                                       │
│  OpenCode host adapter: ctx.model · experimental.generate.text · ctx.session  │
│  Embedded HTTP API + Temporal-style web dashboard (127.0.0.1:4319)            │
└───────────────────────────────────────────────────────────────────────────────┘
        │                                   │
        ▼                                   ▼
  `durflow` tool / `/durflow`         `durflow` CLI  ──►  HTTP API / dashboard
```

## Features

- **Durable steps** — `ctx.step("name", fn, options)` runs once and is memoized forever; replay skips completed operations and never re-executes side effects.
- **Deterministic replay + crash recovery** — every operation is journaled by sequence number. A crashed worker's lease expires, another worker reclaims the run and resumes from the journal. Non-deterministic workflow code is detected instead of silently corrupting state.
- **Retries, backoff and timeouts** — configurable per step (`retries`, `retryDelayMs`, `backoffFactor`, `maxRetryDelayMs`, `timeoutMs`) with progress checkpoints (`context.checkpoint(progress)`) that survive retries and crashes.
- **Durable timers** — `ctx.sleep(msOrDate)` survives restarts; timers fire on the worker poll and release the run.
- **Signals and human approvals** — `ctx.signal("approval", { description })` suspends the run until a signal arrives from the dashboard, tool, CLI or API. Decisions are journaled and never lost.
- **Cancellation** — cancel pending/waiting runs immediately; running runs stop at the next durable boundary with an abort signal and a recorded reason.
- **OpenCode-native compute** —
  - `ctx.generate({ prompt, system, model })` → durable step calling `ctx.experimental.generate.text` with your OpenCode model (defaults to the active model, e.g. OpenCode Go).
  - `ctx.agent({ prompt, agent, model, permissions, title })` → durable step that creates an OpenCode child session, sends an idempotent `msg_…` prompt ID, waits for idle, and extracts the reply + token/cost usage. Session progress (`sessionID`, `promptID`, `promptSent`) is checkpointed so a crash re-attaches instead of duplicating work.
- **Workflow-as-code** — drop `.ts`/`.mts`/`.js`/`.mjs` files into `.opencode/durflow/workflows/`. No package import is required: `export default { name, description, inputExample, async handler(ctx, input) { … } }`. Load errors are surfaced without stopping healthy workflows; reload picks up new/changed files.
- **Embedded HTTP API + web UI** — a dark Temporal-style dashboard served by the plugin itself: workflow catalog with input examples and a start modal, filterable/searchable runs list, run detail with event history timeline, operations table, signals panel, approve/reject buttons, signal and cancel actions, and live polling. Port falls back automatically if `4319` is taken.
- **Tool, slash command and CLI** — the `durflow` tool and `/durflow` command inside OpenCode, plus a `durflow` CLI (`status`, `health`, `workflows`, `reload`, `start`, `run`, `list`, `get`, `signal`, `cancel`, `ui`) that talks to the HTTP API.
- **Watch agents work live** — an **Agent activity** chat viewer streams the real OpenCode session transcript while agents run: user prompts, thinking/reasoning blocks, streamed text, tool calls with inputs/results/errors/durations and token/cost usage (system instruction dumps are hidden). It works for `ctx.agent` steps in Durflow runs (durable snapshots journaled in SQLite) and for `opencode-lifecycle` runs on the Lifecycle detail page; multiple agent sessions get tabs, auto-follow scroll and preserved expanded thinking/tool details.
- **opencode-lifecycle integration** — when [`opencode-lifecycle`](https://github.com/CodyEdwin/opencode-lifecycle) (`>=0.3.0`) is installed alongside Durflow, the dashboard has a **Lifecycle** view (list, detail, start modal), the API/CLI/tool expose lifecycle runs, and workflows can call durable `ctx.lifecycle.start()` / `ctx.lifecycle.wait()`. Reading lifecycle runs also works read-only from `.opencode/lifecycle/runs` with older lifecycle versions.
- **Built-in demo workflows** — `durflow/echo`, `durflow/approval`, `durflow/timer`, `durflow/generate`, `durflow/agent`, `durflow/approval-agent` and `durflow/lifecycle-run` work immediately after install.
- **0 dependencies, 160+ deterministic tests**, TypeScript strict mode, Bun/Node 22.5+ compatible.

## Install

Requires OpenCode with plugin support and Node 22.5+ or Bun.

### From npm (OpenCode project or global config)

Add `opencode-durflow` to the `plugins` array in `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-durflow"]
}
```

Or run OpenCode once and verify the plugin log line `[opencode-durflow] Durflow runtime started` in the OpenCode log. The plugin starts automatically with OpenCode; no separate server is needed.

### From a local checkout

```bash
git clone https://github.com/CodyEdwin/opencode-durflow.git
cd opencode-durflow
bun install
bun run build
```

Then point `opencode.json` at the checkout:

```json
{
  "plugins": ["/absolute/path/to/opencode-durflow"]
}
```

### Verify it is running

- In OpenCode ask the agent to use the `durflow` tool with `action: "status"`, or run `/durflow status`.
- Open `http://127.0.0.1:4319` (or the URL printed by `durflow ui` / `durflow status`).
- From a terminal: `durflow health` (if the CLI is installed) or `curl http://127.0.0.1:4319/api/health`.

If port `4319` is busy, the plugin tries `4320`, `4321`, … and prints the actual URL in the status output and OpenCode log.

## Quick start (inside OpenCode)

Use the `durflow` tool (the model calls it) or the `/durflow` slash command:

```text
/durflow status
/durflow workflows
/durflow start durflow/echo {"message":"Hello Durflow"}
/durflow start durflow/approval {"request":"Deploy v1 to production"}
/durflow signal <runId> approval {"approved":true,"approver":"me"}
/durflow get <runId>
/durflow list waiting
/durflow reload
```

Or ask the agent naturally:

> Start the `durflow/approval` workflow for deploying v1, show me the dashboard link, then approve it.

The dashboard opens with the workflow catalog. Click **Start run** on `durflow/approval`, then open the run and click **Approve** (or **Reject**).

### Watch the agent work live

Start any workflow that uses `ctx.agent` (e.g. `durflow/agent`) or a Lifecycle run, then:

- On the Durflow run page open the **Agent activity** tab (or click **● Watch live / View chat** on an agent/lifecycle operation) to watch the chat log update every ~0.65s. While an agent is running, a green **LIVE** pill and “Agent is working” banner point you straight to it.
- On a Lifecycle run detail page the **Agent activity** panel streams the bound OpenCode session automatically.
- From chat/terminal use the `durflow` tool `action: "transcript"`, `/durflow transcript <runId>`, `/durflow lifecycle-transcript <lcRunId>`, or `durflow transcript <runId>` / `durflow lifecycle-transcript <lcRunId>` for a text snapshot. See [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) and [`docs/HTTP_API.md`](docs/HTTP_API.md).

### Lifecycle integration

Durflow is designed to work alongside **`opencode-lifecycle`** (the SDLC/autopilot plugin):

- **Lifecycle view in the dashboard** — top-nav **Lifecycle** lists `opencode-lifecycle` runs with phase chain, task/criteria progress, evidence and findings; open a run for tasks, acceptance criteria, evidence, findings, decisions, transitions and rendered Markdown artifacts (`brief.md`, `plan.md`, `review.md`, …). **+ Start lifecycle run** launches an Autopilot or Guided run in a background OpenCode session when `opencode-lifecycle >= 0.3.0` is enabled.
- **Durable workflow primitives** — workflows get `ctx.lifecycle.start({ goal, target, autonomy, title? })` (journaled with session/run-id checkpoints) and `ctx.lifecycle.wait(runId, { pollIntervalMs, timeoutMs, stopOn })` (durable polling step). The built-in `durflow/lifecycle-run` workflow composes them to launch a Lifecycle run and wait for its result across crashes/restarts.
- **Tool / command / CLI** — `durflow` tool `action: "lifecycle"` (optional `goal` to start, `lifecycleRunId` to inspect), `/durflow lifecycle [start <goal> | <runId>]`, and `durflow lifecycle` / `durflow lifecycle-start "<goal>"`.
- **Graceful degradation** — reading lifecycle runs needs only the on-disk `.opencode/lifecycle/runs/<id>/state.json` artifacts (works with `opencode-lifecycle` 0.2.0+). Starting runs requires `opencode-lifecycle >= 0.3.0` with its `opencode-lifecycle` RPC contract; otherwise Durflow stays read-only and surfaces clear `lifecycle_unavailable` errors. Enable only **one** copy of `opencode-lifecycle` (e.g. do not list both the npm package in the global config and a local checkout in the project config): OpenCode identifies plugins by id and a duplicate `opencode-lifecycle` id can prevent the 0.3.0 copy from registering its RPC.

Enable both plugins together:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-lifecycle", "opencode-durflow"]
}
```

### Write your own workflow

Create `.opencode/durflow/workflows/release-notes.ts`:

```ts
export default {
  name: "my/release-notes",
  description: "Draft release notes, wait for approval, then publish the announcement",
  inputExample: { version: "1.2.3", changes: "Durable timers and a new dashboard" },
  async handler(ctx, input) {
    const changes = await ctx.step("normalize-changes", () => String(input?.changes ?? "").trim());

    const draft = await ctx.generate({
      prompt: `Write three concise release-note bullets for version ${input?.version}:\n${changes}`,
      system: "You are a precise technical writer.",
    });

    const decision = await ctx.signal("approval", { description: `Publish notes for ${input?.version}?` });
    if (!decision?.approved) return { published: false, draft: draft.text };

    await ctx.sleep(2_000); // durable timer; survives restarts
    ctx.log("Release notes published", { version: input?.version });
    return { published: true, draft: draft.text, approvedBy: decision.approver ?? null };
  },
};
```

Reload with `/durflow reload`, the tool's `action: "reload"`, the dashboard's **Reload** button, or `POST /api/workflows/reload`. The workflow appears in the catalog immediately.

See [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) for the full workflow API and [`examples/`](examples/) for ready-to-copy workflows.

## Configuration

Durflow works with zero configuration. To customize, create `.opencode/durflow.json` in your project:

```json
{
  "host": "127.0.0.1",
  "port": 4319,
  "dbPath": ".opencode/durflow/durflow.db",
  "workflowsDir": ".opencode/durflow/workflows",
  "builtinWorkflows": true,
  "ui": true,
  "pollIntervalMs": 100,
  "leaseMs": 10000,
  "maxConcurrentRuns": 4
}
```

| Option | Default | Description |
| --- | --- | --- |
| `host` | `127.0.0.1` | Dashboard/API bind address. |
| `port` | `4319` | Preferred port; the plugin increments on conflicts (`0` picks a random free port). |
| `dbPath` | `.opencode/durflow/durflow.db` | SQLite journal path, relative to the project directory when not absolute. |
| `workflowsDir` | `.opencode/durflow/workflows` | User workflow directory, relative to the project directory when not absolute. |
| `builtinWorkflows` | `true` | Register the six `durflow/*` demo workflows. |
| `ui` | `true` | Start the embedded HTTP API + web dashboard. Even when `false`, the worker and tool/CLI run through the tool or library. |
| `pollIntervalMs` | `100` | Worker wake-up interval for timers and pending/reclaimable runs (10–60000). |
| `leaseMs` | `10000` | Worker lease duration; expired leases are reclaimed (100–3600000). |
| `maxConcurrentRuns` | `4` | Maximum runs executing concurrently in this process (1–64). |

Values can also be supplied through the plugin's `options` object in OpenCode/config; options override the file. Invalid or malformed files fall back to defaults with a logged warning. Config is read when the plugin loads — restart OpenCode after editing it.

## CLI

The `durflow` CLI (installed with the package) talks to the embedded HTTP API:

```bash
durflow status
durflow health
durflow workflows [--json]
durflow reload
durflow start <workflow> [--input '<json>' | --input-file <file>] [--id <runId>] [--wait] [--timeout <ms>]
durflow run <workflow> [--input '<json>' | --input-file <file>] [--id <runId>] [--timeout <ms>]
durflow list [--status <statuses>] [--workflow <name>] [--search <query>] [--limit <n>] [--json]
durflow get <runId> [--json]          # aliases: show, inspect
durflow signal <runId> <name> [--payload '<json>' | --payload-file <file>]
durflow cancel <runId> [--reason <text>]
durflow lifecycle [runId] [--json]     # opencode-lifecycle runs (list or detail)
durflow transcript <runId> [--session <sessionID>] [--limit <n>] [--json]
durflow lifecycle-transcript <runId> [--limit <n>] [--json]
durflow lifecycle-start <goal> [--target <implemented|released|operated>] [--autonomy <guided|autopilot>] [--guided] [--title <title>] [--json]
durflow ui [--open]
durflow version | durflow help [command]
```

- Server URL: `--url <url>` or `$DURFLOW_URL`, default `http://127.0.0.1:4319`.
- `start` creates a run and returns immediately; add `--wait` to block until it reaches a terminal status or is suspended waiting on a signal/timer. `run` is shorthand for `start --wait`.
- `--wait`/`run` print a hint to stderr with the exact `durflow signal` command when the run is waiting, and exit non-zero for failed/cancelled/timed-out runs.
- Exit codes: `0` success, `1` server/API error or failed run, `2` invalid usage/arguments.
- Colors are used only on TTYs; set `NO_COLOR=1` to disable.

## HTTP API

All endpoints are served by the plugin at the dashboard base URL. JSON in, JSON out; errors use `{ "error": { "code", "message" } }`.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | Web dashboard (single-page app). |
| `GET` | `/api/health` | `{ ok, name, version, projectName, startedAt, uptimeMs, worker }`. |
| `GET` | `/api/stats` | Run counts by status, workflow count, worker info, workflow error count. |
| `GET` | `/api/workflows` | `{ workflows: [...], errors: [...], counts: { user, builtin } }`. |
| `POST` | `/api/workflows/reload` | Re-import workflow files; returns the same payload as `GET /api/workflows`. |
| `GET` | `/api/runs?status=&workflow=&search=&limit=&offset=` | List/filter runs (newest first) with `total`, `counts`. |
| `POST` | `/api/runs` | Start a run: `{ workflow, input?, id?, metadata? }` → `201 { run }`. |
| `GET` | `/api/runs/:id` | Run detail: `{ run, operations, signals, events, workflowDescription }`. |
| `POST` | `/api/runs/:id/signal` | Deliver `{ name, payload? }` → `{ signal, run }`. |
| `POST` | `/api/runs/:id/cancel` | Request cancellation `{ reason? }` → `{ run, immediate }`. |
| `GET` | `/api/runs/:id/events?after=<eventId>` | Server-Sent Events stream (also supports `Last-Event-ID`); closes after a terminal event. |
| `GET` | `/api/runs/:id/transcript` | Live/recent agent chat transcripts for agent and lifecycle operations: `{ runId, runStatus, transcripts: [{ sessionID, seq, operationSeqs, kind, name, operationStatus, active, lifecycleRunId?, updatedAt, transcript }] }`. |
| `GET` | `/api/lifecycle/runs/:id/transcript` | Live Lifecycle session chat: `{ lifecycleRunId, sessionID, lifecycleStatus, phase, updatedAt, transcript }` (501 `transcript_unavailable` without session access). |
| `GET` | `/api/lifecycle/runs` | List `opencode-lifecycle` runs (read from disk) + status counts, `canStart`, `artifactDir`. |
| `POST` | `/api/lifecycle/runs` | Start a Lifecycle run: `{ goal, target?, autonomy?, title? }` → `201 { runId, sessionID, run, message, existing }` (requires lifecycle >= 0.3.0; `501 lifecycle_unavailable` otherwise). |
| `GET` | `/api/lifecycle/runs/:id` | Lifecycle run detail: `{ run, summary, artifacts: { "plan.md": "…" }, artifactDir }`. |

See [`docs/HTTP_API.md`](docs/HTTP_API.md) for request/response examples and status semantics.

Example:

```bash
curl -s -X POST http://127.0.0.1:4319/api/runs \
  -H 'Content-Type: application/json' \
  -d '{"workflow":"durflow/approval","input":{"request":"Deploy v1"},"id":"deploy_v1"}'

curl -s -X POST http://127.0.0.1:4319/api/runs/deploy_v1/signal \
  -H 'Content-Type: application/json' \
  -d '{"name":"approval","payload":{"approved":true,"approver":"me"}}'

curl -s http://127.0.0.1:4319/api/runs/deploy_v1
```

## Built-in workflows

| Name | Input example | What it demonstrates |
| --- | --- | --- |
| `durflow/echo` | `{ "message": "Hello from Durflow" }` | Durable `step`, `log`, result. |
| `durflow/approval` | `{ "request": "Approve this", "risk": "medium" }` | `signal` waiting for a human `approval` decision. |
| `durflow/timer` | `{ "seconds": 5, "message": "Timer finished" }` | Durable `sleep` timer surviving restarts. |
| `durflow/generate` | `{ "prompt": "…", "system": "…", "model": "provider/model" }` | `ctx.generate` through OpenCode's configured model (OpenCode Go by default). |
| `durflow/agent` | `{ "prompt": "…", "agent": "general", "permissions": [...] }` | Full OpenCode child-session agent step with usage extraction. |
| `durflow/approval-agent` | `{ "request": "…", "prompt": "…" }` | Human approval gate before running an OpenCode agent. |
| `durflow/lifecycle-run` | `{ "goal": "Add a README section", "target": "implemented", "autonomy": "autopilot", "timeoutMs": 21600000, "pollIntervalMs": 1000 }` | Starts an `opencode-lifecycle` run and durably waits for it (requires lifecycle >= 0.3.0). |

## How it works (short version)

1. A workflow run is created in SQLite (`runs` row, status `pending`) with its input.
2. A worker claims the run with a lease, heartbeats it, and executes the workflow handler inside a replay context.
3. Each durable call (`step`, `generate`, `agent`, `sleep`, `signal`) gets the next monotonic sequence number. On first execution the result/error is written to `operations` and `events`; on replay the recorded result is returned without re-running the body.
4. When the handler suspends on `sleep` or `signal`, the run is marked `waiting` with a `waitingFor` descriptor and the worker is freed. Timers become due on poll; signals are delivered via the API and wake the run on the next poll.
5. If the process crashes, the lease expires (or is expired on reclaim) and the same or another worker claims the run, replays completed operations from the journal and re-attaches to in-flight agent sessions using the checkpointed `sessionID`/`promptID`.
6. Cancellation sets `cancelRequested`; waiting runs are cancelled immediately, running runs abort at the next durable step boundary.

More detail: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Development

```bash
bun install
bun run typecheck   # tsc --noEmit (src + tests)
bun test            # deterministic test suite (no network)
bun run build       # dist/plugin.js + dist/cli.js + declarations
```

See [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for testing strategy, live OpenCode validation steps and release instructions, and [`AGENTS.md`](AGENTS.md) for repository invariants.

## Limitations

- Durflow is a single-project local runtime: one SQLite database and worker pool per OpenCode project directory. It intentionally does not implement multi-region sharding or a distributed task queue.
- Workflows run inside the OpenCode process; long blocking CPU loops should be split into steps so cancellation and leases remain responsive.
- Agent steps rely on OpenCode's child sessions; their permissions are governed by the agent and any `permissions` rules you pass.
- The embedded API binds to localhost by default and has no authentication. If you set `host` to a public interface, put it behind your own access control.
- Workflow code is trusted project code (it is imported and executed in the plugin process), exactly like other OpenCode plugins.

## License

MIT © ReichArch. See [LICENSE](LICENSE).
