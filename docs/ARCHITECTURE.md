# Architecture

Durflow is a single-process, SQLite-backed durable execution engine embedded in OpenCode as a plugin. This document explains the moving parts, the durability model and the invariants that keep replay deterministic.

## Modules

| File | Responsibility |
| --- | --- |
| `src/config.ts` | Config defaults, `.opencode/durflow.json` loading, plugin options merge, clamping, JSON schema. |
| `src/core/errors.ts` | `DurflowError` hierarchy: validation, configuration, conflict, non-determinism, cancellation, timeout, `SuspendError` (internal control flow), `RuntimeStoppedError`. |
| `src/core/types.ts` | Records: `RunRecord`, `OperationRecord`, `SignalRecord`, `EventRecord`, statuses, `WaitingFor`. |
| `src/core/store.ts` | `DurflowStore` around `node:sqlite` (`DatabaseSync`): schema migrations, WAL, transactional helpers, run/op/signal/event repositories, claim/lease/reclaim queries, counts, list filters. |
| `src/core/context.ts` | `RunContext`: deterministic replay engine and the workflow-facing durable primitives (`step`, `generate`, `agent`, `sleep`, `signal`, `log`, `throwIfCancelled`); polls/persists live agent transcripts while waiting. |
| `src/core/runtime.ts` | `DurflowRuntime`: workflow registry, create/list/get/signal/cancel APIs, worker scheduler, lease heartbeat and reclaim, cancellation enforcement, event subscription, `drain()` for tests. |
| `src/host/types.ts` | `DurflowHost` interface and model spec parsing (`provider/model#variant`). |
| `src/host/extract.ts` | Pure extraction of reply text and usage from OpenCode session context/messages. |
| `src/host/transcript.ts` | Pure normalization/formatting of session contexts into bounded chat transcripts (user, assistant text/reasoning, tools with states/input/output/error/timing, usage, synthetic/system), plus text formatter for tool/CLI. |
| `src/host/opencode.ts` | `createOpenCodeHost(ctx)`: model resolution, `experimental.generate.text`, child-session create/prompt/wait/context, cleanup. |
| `src/workflows/types.ts` | `defineWorkflow`, `WorkflowDefinition`, `WorkflowContext`, `RetryOptions`, generate/agent options. |
| `src/workflows/builtin.ts` | Six built-in `durflow/*` demo workflows. |
| `src/workflows/loader.ts` | Discovery of workflow files under the workflows directory, cache-busted dynamic import, validation, duplicate detection, merged built-in/user registry, load-error reporting. |
| `src/server.ts` | Embedded `node:http` server: REST API, JSON validation, SSE, static dashboard HTML, security headers, port-increment fallback, clean shutdown. |
| `src/ui/dashboard.ts` | Self-contained HTML/CSS/JS dashboard (`renderDashboard`) with Runs, Workflows and Lifecycle views, no build step or external assets. |
| `src/integrations/lifecycle.ts` | `opencode-lifecycle` integration: read-only artifact reader (runs, summaries, phases/progress, artifacts), project config `artifactDir`, file/RPC+session bridges, matching RPC contract, errors and formatting. |
| `src/plugin.ts` | OpenCode plugin entry: config, host, lifecycle bridge, runtime, workflow loading/reload, API lifecycle, `durflow` tool, `/durflow` command, cleanup, public library exports. |
| `src/cli.ts` + `bin/durflow` | Zero-dependency CLI over the HTTP API with human and `--json` output. |
| `src/version.ts` | `PLUGIN_ID`, `PLUGIN_VERSION`, `TOOL_NAME`. |

## Data model (SQLite)

The database lives at `.opencode/durflow/durflow.db` (configurable). `PRAGMA journal_mode = WAL`, `busy_timeout`, and foreign keys are enabled. Schema version is tracked in the `meta` table (`schema_version`); migration 1 creates:

- `runs` — `id`, `workflow`, `input` (JSON), `status` (`pending|running|waiting|completed|failed|cancelled`), `output` (JSON), `error` (JSON), `waiting_for` (JSON), `cancel_requested`, `current_seq`, `metadata`, `lease_owner`, `lease_expires_at`, `created_at`, `updated_at`, `started_at`, `finished_at`. Indexes on status, created time, workflow, and `(status, lease_expires_at)`.
- `operations` — primary key `(run_id, seq)`: `kind` (`step|sleep|signal|generate|agent`), `name`, `status` (`running|completed|failed`), `attempts`, `result`, `error`, `progress` (JSON checkpoint), `wake_at`, timestamps.
- `signals` — autoincrement `id`, `run_id`, `name`, `payload`, `consumed_seq`, timestamps. Indexed by `(run_id, name, consumed_seq, id)`.
- `events` — autoincrement `id`, `run_id`, `type`, `data`, optional dedupe `key`, `created_at`. Unique partial index on `(run_id, key) WHERE key IS NOT NULL` makes event emission idempotent across replays.
- `transcripts` (migration 2) — primary key `(run_id, seq)`: `session_id`, `status`, `data` (normalized `AgentTranscript` JSON), `updated_at`. Stores live/durable chat snapshots for `agent` and `lifecycle` operations; cascades with the run. Indexed by run/updated_at and session_id.

Results are stored as `{"value": ...}` envelopes so `undefined`/`null`/objects round-trip unambiguously. All mutations that must be atomic run through `store.transaction(fn)`.

## Deterministic execution and replay

A run's handler is re-executed from the top on every resume. Determinism comes from a **monotonic operation sequence** inside `RunContext`:

- Each durable call takes `seq = nextSeq()` (starting at 0) and looks up the journal row `(runId, seq)`.
- `verifyHistory` checks that an existing row has the same `kind` and `name`. If workflow code changed shape between executions, `NonDeterminismError` fails the run with a clear mismatch description instead of corrupting state.
- If the op is `completed`, its stored `result` is returned and the handler body is **not** executed again. For `step` that means side effects run exactly once.
- If the op is `running` (crash or retry mid-operation), it is executed again with `attempt >= 2`; attempts count is persisted per attempt.
- `generate` and `agent` are implemented as durable operations with retry defaults (`generate`: 2 retries / 400 ms base delay; `agent`: 1 retry / 750 ms) and optional `timeoutMs`.
- `ctx.log(message, data)` writes a `log` event with a dedupe key derived from the operation sequence and call index, so replay does not duplicate logs.

When an operation suspends (`sleep` not due, `signal` not yet delivered), the context throws an internal `SuspendError`. The runtime catches it, marks the run `waiting` with a `waitingFor` descriptor (`{ kind: "timer", dueAt, seq }` or `{ kind: "signal", name, description }`), logs `run.suspended`, releases the lease, and schedules the next poll.

### Steps, retries, backoff, timeouts and checkpoints

`ctx.step(name, handler, options)`:

- `retries` (default 0) is the number of *additional* attempts; `backoffFactor` (default 2), `retryDelayMs` (default 200), `maxRetryDelayMs` (default 30000), `timeoutMs` (optional per attempt).
- Each attempt receives `{ runId, seq, name, attempt, signal, progress, checkpoint }`.
- `checkpoint(progress)` persists JSON immediately on the op row. If the worker crashes or a retry happens, the next attempt receives the latest `progress` instead of `undefined`.
- A failed attempt records an error and event; between attempts the runtime sleeps with abort awareness, then increments attempts. If the run is cancelled or the worker stops during backoff, the error propagates promptly.
- Exhausted retries fail the operation and the run (`run.failed`) with a serialized error (`name`, `message`, `code`, `retryable`, `stack`).

### Durable timers

`ctx.sleep(msOrDate)` computes an absolute `wakeAt`. First time: it records a `timer.scheduled` event and suspends. On each poll the runtime checks due timers and moves the run back to `pending`; the replay reaches the sleep op again, sees `wakeAt <= now`, marks it completed, emits `timer.fired`, sets `waitingFor = null`, and returns `wakeAt`. Negative/zero durations complete immediately. On resume after a crash the same absolute `wakeAt` is honored, so timers never restart from zero.

### Signals

`ctx.signal(name, { description })`:

1. If an unconsumed signal row exists for `(run, name)`, it is consumed (`consumed_seq = seq`), the op completes with the payload, and the run continues on the same execution (with a `run.resumed`/`signal.consumed` event trail).
2. Otherwise, if the op row does not exist, it is created as `running` attempt 0, `signal.waiting` + `run.suspended` events are emitted, and the run waits.
3. Delivery through the API inserts a row into `signals`. If the run was `waiting` on that signal name, the run is set to `pending` (`run.resumed`, `signal.received`) so a worker picks it up. Signals may also be delivered early to a running/pending run and are consumed when the op executes.
4. Delivering to a terminal run is rejected. Multiple signals queue by autoincrement id; each op consumes the oldest unconsumed one matching the name.

### Cancellation

`runtime.cancel(runId, reason)`:

- Terminal runs return a conflict-style result (`already completed/failed/cancelled`).
- `pending` or `waiting` runs become `cancelled` immediately (`run.cancelled`), and any pending timers no longer fire.
- `running` runs set `cancel_requested` and emit `cancel.requested`. If the run is active in this worker, its execution controller is aborted immediately with `CancelledError(message)` (the heartbeat also watches `cancel_requested` as a backstop). The context converts abort into `CancelledError` at step boundaries/backoff/timer waits and passes it through step abort signals. Handlers can call `ctx.throwIfCancelled()` or observe `ctx.cancelled` for cooperative cancellation. When the abort propagates, the run is persisted as `cancelled` with the reason in `error.message`.
- `ctx.cancelled` reflects `cancelRequested` or the abort signal.

## Worker scheduling, leases and crash recovery

- `DurflowRuntime.start()` runs an unref'd interval (`pollIntervalMs`). Each tick (serialized by a `scheduleQueued` guard) releases due timers and calls `store.claimRuns({ owner, now, leaseMs, limit: freeSlots })`.
- Before claiming, `wakeDueTimers` moves `waiting` timer runs whose `waitingFor.dueAt <= now` back to `pending` (clearing `waitingFor`).
- Claimable runs are `pending` runs and `running` runs whose lease is missing or expired (`lease_expires_at <= now`), oldest first, up to the number of free worker slots. Claiming sets `status = running`, `lease_owner`, `lease_expires_at = now + leaseMs`, and `started_at` if unset.
- A claimed run whose previous status was `running` is a recovery: the runtime emits `run.reclaimed` and resumes from the journal. A `pending` run with a prior `started_at` is a resume; otherwise it is a first start.
- While executing, a heartbeat fires every `max(25ms, floor(leaseMs / 3))` and extends `lease_expires_at` for the owning worker. It also checks `cancel_requested` and aborts the execution controller if cancellation was requested.
- If the process dies, `lease_expires_at` passes. The next `DurflowRuntime` pointed at the same DB (new process, restart, or another worker) reclaims the run, replays completed operations, and resumes from the first incomplete one. Completed steps are never re-run.
- `stop()` stops scheduling and waits for in-flight executions. `stop({ abort: true })` (used on plugin shutdown) aborts in-flight executions with `RuntimeStoppedError` and releases those runs back to `pending` (`run.released`) so another worker can pick them up immediately, without marking them failed or cancelled.
- `drain()` deterministically claims and executes all currently runnable work; tests use it alongside a fake clock instead of timers.

## OpenCode host adapter

`createOpenCodeHost(ctx, { directory, logger })` implements `DurflowHost`:

- **Model resolution** — `defaultModel()` calls `ctx.model.default()` (result may be wrapped in `{ location, data }`); explicit specs accept `"provider/model"` or `"provider/model#variant"` (or `{ providerID, id, variant }`). The host validates the model exists via `ctx.model.list()` when available; resolved refs are cached.
- **`generateText({ prompt, model, signal })`** — calls `ctx.experimental.generate.text({ prompt, model: { providerID, id, variant? } })` and reads `{ text }` defensively from the result shape. Abort is supported when the API accepts it.
- **`createSession({ title, agent, model, permissions, metadata })`** — calls `ctx.session.create({ title, location: { directory }, agent, model, metadata, permissions? })`. Metadata tags the session (`durflow: true`, run id, workflow, step seq).
- **`promptSession({ sessionID, id, text })`** — calls `ctx.session.prompt({ sessionID, text, id, delivery: "steer" })`. The message id is deterministic: `msg_` + first 26 hex chars of `sha256(runId + ":" + seq)`, so re-sending after a crash is idempotent.
- **`waitSession(sessionID, signal)`** — waits for idle using `ctx.session.wait({ sessionID })` if present, otherwise polls session status/context until not busy, respecting the abort signal.
- **`readSessionResult(sessionID)`** — reads `ctx.session.context({ sessionID })` (or message API), extracts the last assistant reply text from content parts (ignoring reasoning parts), the assistant message id, agent, model string, and aggregates `tokens` (`input`, `output`, `reasoning`) and `cost` into `usage`. Runs the session in the project directory.
- **`deleteSession(sessionID)`** — best-effort `ctx.session.remove` cleanup helper.

Agent checkpointing lives in `RunContext.agent`: `progress` is `{ v: 1, sessionID?, promptID, promptSent }`. The session is created once, `sessionID` and `promptID` are checkpointed, the prompt is sent and `promptSent: true` is checkpointed, then the runtime waits and reads the result. After a crash, the replay reuses the checkpointed `sessionID` and deterministic `promptID` so the child session is not duplicated and the prompt is not sent twice.

All OpenCode API calls are feature-detected (`typeof ... === "function"`) and errors are wrapped with useful context. The plugin never assumes an API exists, so it degrades gracefully on older OpenCode versions.

## Workflow loading

`loadWorkflowSet({ workflowsDir, includeBuiltins })`:

- Recursively discovers `.ts`, `.mts`, `.js`, `.mjs` files (max depth 3, skipping dot/underscore entries, `node_modules`, `dist`, `.git`, `.d.ts`), sorted for deterministic ordering.
- Imports each with a cache-busting query (`?durflow=<mtime>.<nonce>`), collects workflow objects from `default`, `workflows`, or arrays (and `{ workflows: [...] }`), validates `name` (`^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$`) and `handler` function, and records per-file errors without aborting other files.
- Duplicate user workflow names are reported as load errors; user definitions override built-ins of the same name.
- The plugin tracks `workflowStatus` as `{ errors, files, userCount, builtinCount }` and exposes it through the status tool output, `/api/workflows`, and the dashboard banner.

## HTTP API and dashboard

`startApiServer` uses `node:http`. It binds `host:port`, and if the port is occupied (and `port !== 0`), retries incrementing until it finds a free one. Responses include `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and CORS headers; JSON bodies are size-limited and validated with allow-listed keys. Errors are returned as `{ error: { code, message } }` with 400/404/405/409/500 status codes.

SSE (`GET /api/runs/:id/events`) replays stored events after `after`/`Last-Event-ID`, streams new events through `runtime.subscribe`, sends periodic pings, closes automatically after a terminal event (`run.completed`, `run.failed`, `run.cancelled`), and cleans up on close/error or server shutdown.

The dashboard is a single HTML document with inline CSS and JS (no external fonts, scripts or network calls). Routing is hash-based (`#/`, `#/workflows`, `#/runs?...`, `#/runs/:id`). It polls `/api/runs` and `/api/stats` while open, uses SSE when available, and renders:
- Overview: runtime/worker health, dashboard URL, status counts, recent runs, quick actions.
- Workflows: catalog cards with descriptions, built-in badge, input example and a Start modal prefilled from the example.
- Runs: status filters, workflow filter, search, limit and auto-refresh.
- Run detail: status, input/output/error, waiting-for banner, timeline of events, operations table (kind, name, status, attempts, timing, result/error/progress), signals list with approve/reject quick actions for `approval` signals, custom signal form, cancel button.

## Plugin lifecycle

`opencodeDurflowPlugin.setup(ctx)`:

1. Resolves project directory from `ctx.location.directory` / `ctx.location.project.directory`, loads config with `ctx.options`.
2. Creates the OpenCode host and `DurflowRuntime` (same DB path), loads workflow files and built-ins, registers them, and starts the worker.
3. Starts the API/dashboard if `ui` is true; API failures are logged and do not crash the plugin.
4. Registers the `durflow` tool through `ctx.tool.transform` and the `/durflow` command through `ctx.command.transform`. Command output is relayed to the user via `ctx.session.prompt` (`delivery: "steer"`).
5. Returns an idempotent cleanup function that disposes registrations, closes the API server/SSE connections, and calls `runtime.close({ abort: true })` to release in-flight runs.

The module also exports the library API (`DurflowRuntime`, `DurflowStore`, `RunContext`, `defineWorkflow`, `builtinWorkflows`, loader functions, host factory, server helpers, dashboard renderer) so workflows and programmatic consumers can use Durflow without the plugin.

## opencode-lifecycle integration

Durflow ships without a runtime dependency on `opencode-lifecycle`, but integrates with it through two channels:

1. **On-disk artifacts (read-only, lifecycle 0.2.0+).** `src/integrations/lifecycle.ts` reads `<artifactDir>/runs/<id>/state.json` (default `.opencode/lifecycle`, honoring `.opencode/lifecycle.json`'s `artifactDir`). Run ids are validated (`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$` and never traverse paths); malformed files are ignored. Summaries compute task/criteria/evidence/finding progress and a phase chain for the run's target (`implemented`: plan→build→verify→review; `released`: +release; `operated`: +operate), using `transitions` to mark completed phases and surfacing debug-loop data. Known Markdown artifacts are read with a 128 KiB per-file cap.
2. **OpenCode cross-plugin RPC + sessions (lifecycle 0.3.0+).** `opencode-lifecycle` registers the plain JSON-schema RPC contract `opencode-lifecycle` with `list`, `get`, `status`, and `start` methods (via `ctx.rpc.register`). Durflow's OpenCode bridge calls the matching definition through `ctx.rpc(definition)` and creates background sessions with `ctx.session.create` (Autopilot runs use agent `lifecycle-autopilot`; guided runs leave agent selection to the lifecycle plugin). `start` is idempotent per `(sessionID, same goal)` so retries never duplicate runs; failures return `{ ok: false, error }`, which the bridge maps to `lifecycle_unavailable` / `lifecycle_conflict` / `lifecycle_error` `DurflowError`s. Created sessions are removed best-effort if start fails.
3. **Durable workflow primitives.** `RunContext.lifecycle` exposes `list()`, `get()`, `start()` and `wait()` to workflows. `start` is a durable operation (kind `lifecycle`, name `lifecycle.start`): it checkpoints `{ v, sessionID }` immediately after session creation and `{ runId }` after the RPC start, so crash recovery reuses the same session and the idempotent RPC start returns the existing run rather than creating another. `wait` is a durable polling operation (`lifecycle.wait`) inside `runHandler`; it checkpoints start time and last observed status/phase, polls the artifact reader, respects cancellation/worker-stop via its abort signal, and returns `{ detail, timedOut }` when a `stopOn` status (default `done`, `abandoned`, `blocked`) or the timeout is reached. If the bridge is absent or cannot start, operations fail with non-retryable `lifecycle_unavailable`; `list`/`get` degrade to `[]`/`undefined`.
4. **Surfaces.** `GET/POST /api/lifecycle/runs`, `GET /api/lifecycle/runs/:id`; dashboard Lifecycle nav/list/detail/start modal with live polling; `durflow` tool `action=lifecycle`; `/durflow lifecycle`; CLI `lifecycle` / `lifecycle-start`; built-in `durflow/lifecycle-run` workflow. Error codes map to HTTP 400 (`lifecycle_invalid`), 404 (`lifecycle_not_found`), 409 (`lifecycle_conflict`), 501 (`lifecycle_unavailable`), and 500 (`lifecycle_error`).

When the lifecycle plugin is not installed at all, the dashboard still loads, the lifecycle list is empty, and start attempts return read-only guidance. No Durflow engine behavior depends on lifecycle being present.

## Live agent transcripts (watch agents work)

Users can watch an agent's OpenCode chat log while it works — both for `ctx.agent` steps in Durflow runs and for `opencode-lifecycle` runs.

- **Normalization.** `src/host/transcript.ts` (`normalizeTranscript`) converts `ctx.session.context()` entries into `{ sessionID, status, updatedAt, messages, totalMessages, truncated }`. Supported message types: `user` (text + attachment count), `assistant` (agent, model, timing/finish/error, tokens/cost, and `content` parts: `text`, `reasoning` with timing, `tool` with id/name/status/input/output/error/title/timestamps/duration), `synthetic` notes, and `compaction` summaries. `system` instruction dumps (e.g. lifecycle context updates), `idle`, `agent-switched`, `model-switched` and unknown entries are ignored so the chat log stays focused on the conversation and tool work. Status derives from the last assistant entry (`error`, incomplete → `running`, otherwise `idle`) and can be overridden with `{ active: true|false }`.
- **Bounds.** Part text/output/input strings are capped (`maxPartChars` 12,000 default; recursive value capping for tool inputs), transcripts keep the latest `maxMessages` (200 default) and drop oldest messages until serialized size fits `maxChars` (600,000 default); `truncated` flags loss. `formatTranscriptText` keeps the tail within `maxChars` and supports `limit`/`includeReasoning`/`includeTools`.
- **Live capture for agent steps.** During `ctx.agent`, `RunContext` calls `host.readSessionTranscript(sessionID, { active })` immediately, then polls every `transcriptPollIntervalMs` (default 250ms, clamped 25–10000) while `waitSession` runs, and saves changed snapshots via `store.saveTranscript(runId, seq, sessionID, transcript, now)`. The poller uses an abortable timer, stops on completion/cancel/worker abort, and is best-effort: transcript read/save failures never fail the agent step. Snapshots are replaced per `(run_id, seq)` so SQLite does not grow per poll. On crash/reclaim the existing snapshot remains and polling resumes.
- **Lifecycle sessions.** The OpenCode lifecycle bridge exposes `readSessionTranscript(sessionID)` using the same `session.context` + normalizer. The file-only bridge (no OpenCode session access) omits it and the API returns `501 transcript_unavailable`.
- **Aggregation.** `DurflowRuntime.getRunTranscripts(runId)` scans operation rows of kind `agent` and `lifecycle`. It derives `sessionID` (and `lifecycleRunId` for lifecycle ops) from operation `result`/`progress`; `lifecycle.wait` progress records both so start + wait operations correlate and dedupe to one session entry with `operationSeqs` (e.g. `[0,1]`). While an operation is running, or when no snapshot exists, it live-fetches from the host/lifecycle bridge and persists the snapshot; otherwise it serves the durable snapshot. Entries are sorted active-first, then newest seq, and expose `active`, `operationStatus`, `kind`, `name`, `lifecycleRunId`, `updatedAt`, and `transcript`.
- **HTTP API.** `GET /api/runs/:id/transcript` returns `{ runId, runStatus, transcripts }`; `GET /api/lifecycle/runs/:id/transcript` validates the lifecycle run/session and returns `{ lifecycleRunId, sessionID, lifecycleStatus, phase, updatedAt, transcript }` (404 missing run/session, 501 when no session bridge or context read fails).
- **Dashboard.** The run detail page adds an **Agent activity** tab (rendered from `/transcript`) with session chips when multiple agent/lifecycle sessions exist, a LIVE badge while any op is active, an active "Agent is working — Watch live" banner, and chat rendering: user prompts, collapsible thinking (open by default while streaming), text blocks, tool cards (status badge, duration, concise input summary, collapsible JSON input, always-visible output/error), usage footer. The Lifecycle detail page includes the same chat shell directly under the run header, polling `/api/lifecycle/runs/:id/transcript` while the run is active. A 650ms live poller updates only the chat slot (not the whole page); scroll position/auto-follow and expanded `<details>` are preserved via `state.chatScroll`/`state.chatOpen` and capture listeners; a **↓ Latest** button re-pins follow mode.
- **Tool / command / CLI.** `durflow` tool `action=transcript` (runId or lifecycleRunId, optional sessionID/limit), `/durflow transcript`, `/durflow lifecycle-transcript`, and `durflow transcript` / `durflow lifecycle-transcript` format snapshots via `formatTranscriptText` (CLI supports `--session`, `--limit`, `--json`).

Polling `session.context` is intentional: the promise plugin API exposes current persisted session messages (OpenCode updates them as streaming/tool state changes via `SessionMessageContentUpdated`) and `session.wait`, but no public per-token stream; this works identically for Durflow child sessions and lifecycle-bound sessions without private APIs or runtime dependencies.

## Failure model

| Failure | Behavior |
| --- | --- |
| Step throws | Retried per options; then op `failed`, run `failed` (`run.failed`) with serialized error. Completed earlier ops stay memoized. |
| Step times out (`timeoutMs`) | Attempt aborted with `StepTimeoutError`; retried/failed like any error. |
| Worker process crashes | SQLite state is durable; lease expiry lets another worker reclaim and replay. In-flight checkpointed agent session is re-attached. |
| Worker shuts down cleanly | `close({ abort: true })` aborts in-flight executions and releases runs as `pending` (`run.released`) for immediate resume. |
| Timer due during downtime | On restart, claim sees due `waiting` timer and completes it. |
| Signal arrives while worker offline | Stored in `signals`; consumed on next execution. |
| Cancellation while running | `cancel_requested` observed by heartbeat; abort signal at next boundary; run persisted `cancelled`. |
| Non-deterministic workflow edit | Sequence mismatch raises `NonDeterminismError` and fails the run without mutating the mismatched op. |
| Transcript read/poll fails | Best-effort: ignored by the agent poller; stored snapshots remain. Dashboard shows a loading/unavailable note; API returns empty transcript list or 501 for lifecycle sessions without session access. |
| Lifecycle RPC unavailable | Lifecycle start fails with `lifecycle_unavailable`; list/get/dashboard remain read-only from artifacts. |
| Worker crash during `ctx.lifecycle.start` | Session id is already checkpointed; replay reuses it and the idempotent lifecycle start returns the existing run. |
| Workflow file syntax/import error | Recorded in load errors; plugin, worker, and healthy workflows keep running. |
| API port busy | Incrementing port fallback; actual URL surfaced in status/log/dashboard. |

## Security notes

- API/UI default to `127.0.0.1`; there is no auth layer. Binding to a non-loopback host exposes run control and workflow triggers to that network.
- Workflow files are imported and executed with plugin privileges; only add workflows you trust.
- Input validation allow-lists keys on POST bodies, caps body size, and escapes dynamic strings in the dashboard before inserting into the DOM.
- The SQLite database is local plaintext storage under `.opencode/durflow/`; do not put secrets in run inputs or workflow outputs if that directory is shared.
