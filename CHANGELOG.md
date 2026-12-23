# Changelog

All notable changes to `opencode-durflow` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-23

### Added

- **Live agent activity / chat transcript viewer.** Watch AI agents work in progress in the dashboard, close to the OpenCode chat log:
  - Pure `src/host/transcript.ts` normalizes `ctx.session.context()` into bounded chat transcripts: user prompts, assistant thinking/reasoning blocks, streamed text, tool calls (`streaming`/`running`/`completed`/`error`) with inputs, outputs, errors, durations, titles, model/agent, tokens and cost; caps/truncates long content and messages; `formatTranscriptText()` renders readable logs for tools/CLI.
  - Durable `transcripts` SQLite table (schema migration 2) with `saveTranscript`/`getTranscript`/`listTranscripts`; `RunContext.agent` polls and journals live snapshots while waiting (plus a final snapshot) so transcripts stay viewable after completion/crash and recover on replay.
  - `DurflowHost.readSessionTranscript()` implemented by the OpenCode host; `opencode-lifecycle` bridge reads Lifecycle session transcripts via the same OpenCode context.
  - `runtime.getRunTranscripts(runId)` aggregates/dedupes transcripts per session for `agent` and `lifecycle` operations (start + wait of `durflow/lifecycle-run`), live-fetching while active and falling back to durable snapshots.
  - HTTP API `GET /api/runs/:id/transcript` and `GET /api/lifecycle/runs/:id/transcript` (clear 501 `transcript_unavailable` / 404 handling).
  - Dashboard: **Agent activity** tab on Durflow run pages (with session tabs, LIVE badge, active agent banner, Watch/View chat buttons on operations, auto-follow scroll, preserved expanded details, thinking and tool cards) and a live **Agent activity** chat panel on Lifecycle run detail; polls every ~0.65s while watching.
  - Tool action `transcript` (`runId` or `lifecycleRunId`, optional `sessionID`/`limit`), `/durflow transcript <runId> [sessionID]`, `/durflow lifecycle-transcript <lcRunId>`, and CLI `durflow transcript` / `durflow lifecycle-transcript` with `--session`, `--limit`, `--json`.
- 167 deterministic tests (new transcript normalization/formatting, store persistence, live agent polling, lifecycle transcript aggregation, API, dashboard JS/HTML checks, plugin tool/commands, CLI).

### Changed

- `ctx.lifecycle.wait` progress checkpoints now also record the lifecycle `runId` and `sessionID`, letting transcript aggregation correlate start/wait operations.

## [0.1.0] - 2026-12-23

Initial public release.

### Added

- **Durable execution engine** (`src/core`):
  - SQLite journal (`node:sqlite`) with WAL mode, schema migrations, transactions, and typed repositories for runs, operations, signals and events.
  - Deterministic replay with monotonic operation sequence numbers, memoized completed steps, non-determinism detection, and replay-deduplicated logs.
  - Durable steps with retries, exponential backoff, per-attempt timeouts, abort signals and JSON progress checkpoints.
  - Durable timers (`ctx.sleep`) with absolute wake times that survive restarts.
  - Durable signals (`ctx.signal`) for human approvals and queued deliveries.
  - Cancellation for pending, waiting and running runs, with immediate cancellation of waiting runs and abort at the next durable boundary for running runs.
  - Worker scheduler with leases, heartbeat renewal, stale-lease reclaim and crash recovery; graceful `stop({ abort: true })` releases in-flight runs back to `pending` for immediate resume.
- **OpenCode host adapter** (`src/host`):
  - Resolves the default OpenCode model or explicit `provider/model#variant` specs via `ctx.model`.
  - `ctx.generate` through `ctx.experimental.generate.text`.
  - `ctx.agent` via OpenCode child sessions (`session.create`, idempotent `msg_` prompt IDs, `session.wait`, context extraction with usage/cost), checkpointing `sessionID`/`promptID` to re-attach after crashes.
  - Works with whatever providers are configured in OpenCode, including OpenCode Go, with no separate API keys.
- **opencode-lifecycle integration** (`src/integrations/lifecycle.ts`, `src/server.ts`, `src/ui/dashboard.ts`, `src/plugin.ts`, `src/cli.ts`):
  - Dashboard top-nav **Lifecycle** view: run list with status/phase/autonomy/target, phase chain, task/criteria progress bars, evidence/finding counts; run detail with tasks, criteria, evidence, findings, decisions, transitions, debug loop, artifact tabs (`plan.md`, `tasks.md`, `review.md`, …) and raw state; **Start lifecycle run** modal (goal, target, autonomy, title) and live polling.
  - Read-only artifact reader for `.opencode/lifecycle/runs/*/state.json` (honors custom `artifactDir`), working with `opencode-lifecycle` 0.2.0+; OpenCode cross-plugin RPC + background-session bridge for starting runs with `opencode-lifecycle >= 0.3.0`.
  - Durable workflow primitives `ctx.lifecycle.start` (journaled sessionID/runId checkpoints, idempotent retry/crash resume) and `ctx.lifecycle.wait` (durable polling step with checkpoints, timeout, abort/cancel), plus `ctx.lifecycle.list/get` and built-in `durflow/lifecycle-run` workflow.
  - HTTP API `GET/POST /api/lifecycle/runs` and `GET /api/lifecycle/runs/:id` with artifacts and clear error mapping; `durflow` tool action `lifecycle`; `/durflow lifecycle`; CLI `lifecycle` / `lifecycle-start`.
- **Workflow API and loader** (`src/workflows`):
  - `WorkflowContext` primitives: `step`, `generate`, `agent`, `sleep`, `signal`, `log`, `throwIfCancelled`, `cancelled`, `run`.
  - `defineWorkflow` helper and plain-object export support.
  - Dynamic discovery of `.ts`/`.mts`/`.js`/`.mjs` files under `.opencode/durflow/workflows`, cache-busted reload, validation, duplicate and load-error reporting.
  - Built-in demo workflows: `durflow/echo`, `durflow/approval`, `durflow/timer`, `durflow/generate`, `durflow/agent`, `durflow/approval-agent`, `durflow/lifecycle-run`.
- **Embedded HTTP API and dashboard** (`src/server.ts`, `src/ui/dashboard.ts`):
  - REST API: health, stats, workflows, reload, runs list/create/detail, signal, cancel, SSE event stream with replay and auto-close.
  - Temporal-style dark single-page dashboard with workflow catalog, start modal, filterable/searchable runs list, run detail timeline, operations table, signals panel, approve/reject actions, signal form, cancel, live polling and auto-refresh.
  - Security headers, input validation, port-increment fallback, clean shutdown.
- **OpenCode plugin** (`src/plugin.ts`):
  - `durflow` tool with actions `status`, `ui`, `workflows`, `reload`, `start`, `list`, `get`, `signal`, `cancel`, `help`.
  - `/durflow` slash command with subcommands mirroring the tool plus `signal`, `cancel`, `help`.
  - Config loading from `.opencode/durflow.json` with defaults and option overrides; `ui`, `builtinWorkflows`, `port`, `host`, `dbPath`, `workflowsDir`, `pollIntervalMs`, `leaseMs`, `maxConcurrentRuns`.
  - Public library exports for programmatic use.
- **CLI** (`src/cli.ts`, `bin/durflow`): `status`, `health`, `workflows`, `reload`, `start`, `run`, `list`, `get`/`show`/`inspect`, `signal`, `cancel`, `ui`, `version`, `help`, with `--json`, `--wait`, `--timeout`, input files, connection error handling and documented exit codes.
- **Tests**: 148 deterministic tests across store, runtime, context, host, lifecycle integration, loader, server/UI, plugin, CLI, and config, plus fake hosts/OpenCode contexts.
- **Docs and examples**: README, `docs/ARCHITECTURE.md`, `docs/WORKFLOWS.md`, `docs/HTTP_API.md`, `docs/DEVELOPMENT.md`, `AGENTS.md`, `CONTRIBUTING.md`, example config and workflows (including an `opencode-lifecycle` orchestration example), GitHub Actions CI and publish workflows.
- **Companion release**: `opencode-lifecycle` 0.3.0 adds the `opencode-lifecycle` cross-plugin RPC contract (`list`, `get`, `status`, `start`), read-only project inspection and idempotent external starts used by this integration.
