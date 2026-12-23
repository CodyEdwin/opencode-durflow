# AGENTS.md

Guidance for AI agents (and humans) working in this repository. Keep this file accurate whenever behavior, structure, commands, or release steps change.

## What this repo is

`opencode-durflow` (Durflow) is a publishable OpenCode V2 plugin (npm package, TypeScript, Bun) that provides **Temporal-style durable execution for AI agents** inside OpenCode:

- Zero-runtime-dependency engine: SQLite journal (`node:sqlite`), deterministic replay, memoized steps, retries/backoff/timeouts/checkpoints, durable timers, signals/human approvals, cancellation, worker leases/heartbeat/reclaim and crash recovery.
- OpenCode-native compute: `ctx.generate` (`experimental.generate.text`) and `ctx.agent` (child sessions with idempotent `msg_` prompt IDs, checkpointed `sessionID`/`promptID`, context/usage extraction), using the user's configured OpenCode models (including OpenCode Go) — no separate model API keys.
- Workflow-as-code: plain `.ts/.js` workflow files under `.opencode/durflow/workflows/` plus seven built-in `durflow/*` demos; dynamic discovery, validation, load-error reporting and cache-busted reload.
- Live agent activity: bounded chat transcripts (`src/host/transcript.ts`, `transcripts` SQLite table, live polling during `ctx.agent`, lifecycle session transcript reads) exposed through `GET /api/runs/:id/transcript`, `GET /api/lifecycle/runs/:id/transcript`, the dashboard Agent activity chat viewer (run detail tab + Lifecycle panel, LIVE badge, auto-follow), tool `action=transcript`, `/durflow transcript|lifecycle-transcript`, and CLI `transcript|lifecycle-transcript`.
- `opencode-lifecycle` integration: read-only lifecycle run reader + dashboard Lifecycle view/API/tool/CLI, plus OpenCode cross-plugin RPC session/run starting and durable `ctx.lifecycle.start`/`wait` primitives and the built-in `durflow/lifecycle-run` workflow.
- Embedded HTTP API + self-contained Temporal-style dashboard (`127.0.0.1:4319`, port fallback), `durflow` tool, `/durflow` slash command, and `durflow` CLI.

Read `README.md`, `docs/ARCHITECTURE.md`, `docs/WORKFLOWS.md`, `docs/HTTP_API.md` and `docs/DEVELOPMENT.md` before changing behavior.

## Commands

```bash
bun install          # dev dependencies only; no runtime deps
bun run typecheck    # tsc --noEmit (strict, src + tests)
bun test             # full deterministic suite (no network)
bun run build        # bundle dist/plugin.js + dist/cli.js; emit .d.ts declarations
```

Run `bun run typecheck && bun test && bun run build` before committing. `dist/` is generated and git-ignored. `PLUGIN_VERSION` in `src/version.ts` is the single source of truth for the version string; keep `package.json` in sync.

## Layout

- `src/config.ts` — config defaults, `.opencode/durflow.json` + options loading, clamping, JSON schema.
- `src/version.ts` — `PLUGIN_ID`, `PLUGIN_VERSION`, `TOOL_NAME`.
- `src/core/errors.ts` — error classes + `serializeError`/`normalizeError`.
- `src/core/types.ts` — `RunRecord`, `OperationRecord`, `SignalRecord`, `EventRecord`, statuses, `WaitingFor`.
- `src/core/store.ts` — `DurflowStore`: SQLite schema migrations, transactions, repositories, claim/lease/reclaim, counts, list filters.
- `src/core/context.ts` — `RunContext`: replay/memoization, non-determinism checks, step retries/backoff/timeout/checkpoint, generate, agent checkpointing, sleep, signal, log, cancellation.
- `src/core/runtime.ts` — `DurflowRuntime`: workflow registry, create/get/list/stats, signals, cancel, worker loop, heartbeat, lease reclaim, `stop`/`close({abort})`, `drain`, event bus.
- `src/host/types.ts` — `DurflowHost` interface, `parseModelSpec`, `normalizeModelSpec`.
- `src/host/extract.ts` — reply/usage extraction from OpenCode session context.
- `src/host/opencode.ts` — `createOpenCodeHost(ctx)` using `ctx.model`, `ctx.experimental.generate.text`, `ctx.session`.
- `src/workflows/types.ts` — `defineWorkflow`, `WorkflowContext`, options/result types.
- `src/host/transcript.ts` — pure normalizer/formatter for OpenCode session contexts into bounded chat transcripts (messages, reasoning, tool states, usage) + `formatTranscriptText` for tool/CLI.
- `src/workflows/builtin.ts` — seven built-in workflows (including `durflow/lifecycle-run`).
- `src/workflows/loader.ts` — recursive discovery, cache-busted dynamic import, validation, duplicate detection, built-in/user merge.
- `src/server.ts` — `startApiServer`/`createRequestHandler`: REST API, validation, SSE, static dashboard, port fallback, security headers.
- `src/ui/dashboard.ts` — `renderDashboard()` HTML/CSS/JS single-page app (no external assets, no template literals inside the embedded JS).
- `src/integrations/lifecycle.ts` — lifecycle artifact reader/summaries/artifacts, `.opencode/lifecycle.json` artifactDir, file bridge, OpenCode RPC+session bridge (matching `opencode-lifecycle` RPC contract), option normalization, errors, formatting.
- `src/plugin.ts` — default OpenCode plugin (`setup`): lifecycle bridge, runtime + API lifecycle, tool/command registration, cleanup, public library exports.
- `src/cli.ts` + `bin/durflow` — CLI over the HTTP API (`runCli(argv, io)` testable in-process).
- `tests/` — deterministic tests with `FakeClock`, `FakeHost`, `makeFakeOpenCode`, temp dirs.
- `examples/` — example config and copyable workflows.
- `docs/` — architecture, workflow authoring, HTTP API, development/release.

## Non-negotiable invariants

- **Zero runtime dependencies.** Production code imports only `node:*` built-ins and relative modules. `@opencode/plugin` is imported with `import type` only. Do not add runtime deps to `package.json`. The lifecycle integration must never import `opencode-lifecycle`; it mirrors the RPC contract (`id: "opencode-lifecycle"`, methods `list/get/status/start`) and reads artifacts directly.
- **Transcript invariants.** `normalizeTranscript` must stay pure and handle OpenCode's real context shapes (`user` text, `assistant` content parts `text|reasoning|tool`, tool states `streaming|running|completed|error`, synthetic notes/compaction; ignore system instruction dumps, idle/switch events) and always bound output (part strings/inputs/outputs ≤ ~12 KB, latest 200 messages, ~600 KB serialized; set `truncated`). Transcript polling in `ctx.agent` (`readSessionTranscript(sessionID, { active })`, default 250ms) is observability-only: best-effort, abortable, never fails or changes the agent step; snapshots upsert per `(run_id, seq)` (migration 2) and final snapshot is saved after wait completes/cancels. `runtime.getRunTranscripts` must live-fetch for active/missing sessions, persist, fall back to stored snapshots when the session disappears, dedupe multiple ops sharing a session (correlate lifecycle start/wait via `runId`/`sessionID`), and return active-first. API errors: 404 run/lifecycle/session missing, 501 `transcript_unavailable` (no session bridge/context failure), 400 invalid id, 405 non-GET. Chat UI must escape every dynamic value, auto-follow/preserve scroll position and expanded reasoning/tool `<details>` across 650ms slot updates, never rerender the whole page for transcript polls, and keep the run detail render guard (`detailSnapshot`) from fighting the chat slot.
- **Lifecycle integration invariants.** Run ids are validated before filesystem access and artifacts capped (128 KiB). `ctx.lifecycle.start` checkpoints `sessionID` before RPC and `runId` after; replay/crash recovery must reuse the checkpointed session and never create duplicate lifecycle runs (the lifecycle RPC start is idempotent per session+goal). `ctx.lifecycle.wait` checkpoints start time/status/phase, respects abort/cancel, returns `{ detail, timedOut }` on stop status or timeout, and fails clearly on `lifecycle_not_found`/`lifecycle_unavailable`. Reading lifecycle runs works without RPC (file bridge); starting requires RPC + session create and returns 501 `lifecycle_unavailable` otherwise. Lifecycle API errors map `lifecycle_invalid`→400, `lifecycle_not_found`→404, `lifecycle_conflict`→409, `lifecycle_unavailable`→501, `lifecycle_error`→500. The dashboard's Lifecycle view must escape all dynamic values and never let a lifecycle error break the Runs/Workflows views.
- **Journal every durable operation.** `step`, `generate`, `agent`, `sleep`, `signal` must go through `RunContext` sequence numbers and SQLite `operations` rows. Completed ops must return their memoized result on replay without invoking handler bodies. `verifyHistory` must reject kind/name mismatches with `NonDeterminismError`.
- **Sequence determinism.** Every replay pass must request the same sequence of ops. Never skip `nextSeq()` on replay paths, and never journal non-durable `Date.now()`/random computations as if they were deterministic. `ctx.log` dedupe keys must keep replay logs from duplicating.
- **Leases and recovery.** Claims must be transactional, heartbeat must renew only the owner's active run, expired leases must be reclaimable, and completed steps must never re-run after reclaim. `stop({ abort: true })` (plugin shutdown) must abort in-flight executions, release those runs to `pending` with `run.released` and no error, and leave terminal runs untouched.
- **Signal wakeups.** Delivering a signal to a run `waiting` on that signal name moves it to `pending` and clears `waitingFor`; early signals queue by id; terminal runs reject signals (`RunConflictError` → HTTP 409). Signals are consumed once (`consumed_seq`).
- **Agent idempotency.** `stablePromptID(runId, seq)` is deterministic (`msg_` + 26 hex of sha256). `agent` checkpoints `{ v, sessionID, promptID, promptSent }` after create and after prompt; replay must reuse the checkpointed `sessionID`/`promptID` instead of creating a new session or resending under a different id.
- **OpenCode API feature detection.** Everything on the OpenCode `ctx` is optional: check `typeof … === "function"` and wrap in try/catch with context. Plugin setup must never throw out or prevent other plugins from loading; cleanup must be idempotent and close API server, SSE clients, registrations and runtime in that order.
- **HTTP validation.** POST bodies are JSON objects with allow-listed keys (`assertAllowedKeys`), bodies capped at 1 MiB, query params validated, errors rendered as `{ error: { code, message } }` with correct statuses (400/404/405/409/413/501/500). Never add `eval` or unescaped dynamic HTML to the dashboard; all interpolated dynamic values go through `esc()`/escaping helpers.
- **No template literals in the dashboard's embedded browser JS** (the source uses `String.raw`; accidental nested backticks break the bundle/HTML script). `tests/server.test.ts` parses the generated script with `new Function`; keep it passing.
- **Dashboard is self-contained.** No external fonts, scripts, CDN links or network calls other than same-origin `/api/*`. Dark Temporal-inspired styling, responsive layout, accessible labels/buttons.
- **Workflow loader safety.** Discovery never follows symlink surprises, skips ignored dirs/extensions, validates names against `WORKFLOW_NAME_PATTERN`, reports per-file errors without failing the whole set, and lets user workflows override built-ins of the same name.
- **Config.** Config is loaded once at plugin setup (`loadConfig(directory, ctx.options)`); options override `.opencode/durflow.json`, which overrides defaults. Clamp numeric values and fall back with a logged warning on invalid JSON.

## Testing rules

- Behavior changes need tests in the closest file: `store.test.ts` (persistence/claims), `context.test.ts` (primitives in isolation), `runtime.test.ts` (scheduler, recovery, signals, cancel, retries), `host.test.ts` (OpenCode host via `FakeHost`/fake ctx), `transcript.test.ts` (normalizer/formatter, host transcript read, migration/persist, live agent polling/fallback), `lifecycle.test.ts` (lifecycle reader/summaries/bridge/durable ctx.lifecycle + live transcripts), `loader.test.ts` (discovery/validation), `server.test.ts` (API/UI/SSE + lifecycle/transcript endpoints), `plugin.test.ts` (plugin wiring via `makeFakeOpenCode`, fake lifecycle RPC + transcript surfaces), `cli.test.ts` (CLI against a real test server, lifecycle + transcript commands), `config.test.ts`. Live-verify streaming transcripts in real OpenCode (poll API/dashboard during a tool-using agent) before release.
- Tests must be deterministic and offline: use `FakeClock`, fake hosts, `waitFor` polling with timeouts only for real server/plugin integration tests.
- Prefer assertions on read-back durable state (`getRunDetail`, SQLite/API) and host call logs.
- Add regression tests for every bug fix and keep the full suite green; never weaken or skip a test to make a build pass.
- Examples under `examples/workflows/` are loaded and validated by the loader tests; keep them valid and runnable.

## Docs and release rules

- Keep `README.md`, `docs/*`, `examples/`, this file and `CHANGELOG.md` accurate with every user-visible change. Built-in workflow names/inputs/returns documented in `README.md` and `docs/WORKFLOWS.md` must match `src/workflows/builtin.ts`.
- Release steps live in `docs/DEVELOPMENT.md` ("Release checklist"). CI runs typecheck + tests + build; publish workflow skips npm publish cleanly when `NPM_TOKEN` is not configured.
- Repository: `https://github.com/CodyEdwin/opencode-durflow`; package: `opencode-durflow` on npm; license MIT. Verify the packed tarball includes `dist/`, `bin/`, `docs/`, `examples/` and the top-level docs before publishing.
- Integration release coupling: starting Lifecycle runs from Durflow requires `opencode-lifecycle >= 0.3.0` (RPC contract lives in `opencode-lifecycle/src/rpc.ts` and is mirrored in Durflow's `lifecycleRpcDefinition`). Keep the two definitions and method schemas in sync and release both packages together when changing the contract. Read-only lifecycle views must keep working with older lifecycle versions.
- Never claim a publish or live check that was not actually run; record exact commands and observed results.
