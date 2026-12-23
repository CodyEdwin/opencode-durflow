# HTTP API

The Durflow plugin embeds a small HTTP server for its dashboard and API. By default it listens on `http://127.0.0.1:4319`; the port is incremented automatically if the preferred one is occupied.

- Base URL: printed by the `durflow` tool (`action: "ui"`), `/durflow ui`, `durflow ui`, and logged at startup.
- Content type: `application/json` for API responses (except the dashboard HTML and SSE).
- Request bodies must be JSON objects (max 1 MiB) and only allow-listed keys are accepted; unknown fields return `400`.
- Errors have the shape:

```json
{ "error": { "code": "invalid_body", "message": "Field `workflow` must be a non-empty string." } }
```

- Common status codes: `400` invalid body/query/path, `404` unknown run/workflow/route, `405` wrong method, `409` run conflict (duplicate id, terminal run), `413` body too large, `501` reload unavailable, `500` unexpected error.

## Endpoints

### `GET /`

Returns the self-contained dashboard single-page app (HTML/CSS/JS inline, no external requests).

### `GET /api/health`

```json
{
  "ok": true,
  "name": "opencode-durflow",
  "version": "0.1.0",
  "projectName": "my-project",
  "startedAt": 1798019529311,
  "uptimeMs": 8728,
  "worker": {
    "instanceId": "df_4e7a02615cd5",
    "started": true,
    "maxConcurrentRuns": 4,
    "pollIntervalMs": 100,
    "leaseMs": 10000
  }
}
```

### `GET /api/stats`

```json
{
  "counts": { "total": 3, "pending": 0, "running": 1, "waiting": 1, "completed": 1, "failed": 0, "cancelled": 0 },
  "active": 1,
  "worker": { "instanceId": "df_…", "started": true, "maxConcurrentRuns": 4, "pollIntervalMs": 100, "leaseMs": 10000 },
  "workflows": 7,
  "workflowErrors": 0
}
```

### `GET /api/workflows`

```json
{
  "workflows": [
    {
      "name": "my/pipeline",
      "description": "Durable pipeline",
      "inputExample": { "message": "hello" },
      "builtIn": false,
      "source": "/path/to/project/.opencode/durflow/workflows/pipeline.ts"
    }
  ],
  "errors": [{ "file": "/path/to/project/.opencode/durflow/workflows/broken.ts", "error": "…" }],
  "counts": { "user": 1, "builtin": 6 }
}
```

Workflows are sorted with user workflows first, then built-ins alphabetically.

### `POST /api/workflows/reload`

Re-imports workflow files and replaces the registry; returns the same payload as `GET /api/workflows` (with any new load errors). Body can be empty or `{}`.

### `GET /api/runs`

Query parameters:

| Parameter | Description |
| --- | --- |
| `status` | One or more statuses, comma-separated: `pending`, `running`, `waiting`, `completed`, `failed`, `cancelled`. Unknown values return `400`. |
| `workflow` | Exact workflow name filter. |
| `search` | Case-insensitive substring match across run id, workflow, input, output, error. |
| `limit` | Page size, `1`–`500` (default `100`). |
| `offset` | Offset for pagination (default `0`). |

Response (newest first):

```json
{
  "runs": [ /* RunRecord */ ],
  "total": 12,
  "limit": 100,
  "offset": 0,
  "counts": { "total": 12, "pending": 0, "running": 0, "waiting": 1, "completed": 10, "failed": 1, "cancelled": 0 }
}
```

### `POST /api/runs`

Starts a run. Body fields:

| Field | Type | Description |
| --- | --- | --- |
| `workflow` | string (required) | Registered workflow name. |
| `input` | any JSON value | Workflow input. Must be JSON-serializable; defaults to `null`. |
| `id` | string | Optional custom run id: 1–128 chars matching `[A-Za-z0-9][A-Za-z0-9_.:-]*`. Generated as `run_<16 hex>` when omitted. Duplicate ids return `409`. |
| `metadata` | object | Optional JSON object stored with the run. |

Returns `201`:

```json
{ "run": { "id": "deploy_v1", "workflow": "durflow/approval", "input": { "request": "Deploy v1" }, "status": "pending", "cancelRequested": false, "currentSeq": 0, "createdAt": 1798019547974, "updatedAt": 1798019547974 } }
```

Errors: `400 invalid_body` / `invalid_json`, `404 workflow_not_found`, `409 run_conflict`.

### `GET /api/runs/:id`

Returns full detail:

```json
{
  "run": { /* RunRecord, including output / error / waitingFor / lease fields when present */ },
  "operations": [ /* OperationRecord[] ordered by seq */ ],
  "signals": [ /* SignalRecord[] ordered by id */ ],
  "events": [ /* EventRecord[] ordered by id */ ],
  "workflowDescription": "Human-in-the-loop demo: …"
}
```

`RunRecord.status` is one of `pending`, `running`, `waiting`, `completed`, `failed`, `cancelled`. While waiting, `run.waitingFor` is either `{ "kind": "signal", "name": "approval", "description": "…" }` or `{ "kind": "timer", "dueAt": 1798019550000, "seq": 2 }`.

`OperationRecord` fields: `runId`, `seq`, `kind` (`step|sleep|signal|generate|agent`), `name`, `status` (`running|completed|failed`), `attempts`, `result?`, `error?`, `progress?`, `wakeAt?`, timestamps.

`SignalRecord` fields: `id`, `runId`, `name`, `payload`, `consumedSeq?`, `createdAt`, `consumedAt?`.

`EventRecord` fields: `id`, `runId`, `type`, `data?`, `key?`, `createdAt`.

Unknown run ids return `404 run_not_found`.

### `POST /api/runs/:id/signal`

Delivers a durable named signal. Body:

| Field | Type | Description |
| --- | --- | --- |
| `name` | string (required) | Signal name, e.g. `approval`. |
| `payload` | any JSON value | Signal payload (defaults to `null`). |

Returns `200`:

```json
{
  "signal": { "id": 1, "runId": "deploy_v1", "name": "approval", "payload": { "approved": true }, "createdAt": 1798019552000 },
  "run": { "id": "deploy_v1", "status": "pending", "waitingFor": null, "…": "…" }
}
```

If the run was `waiting` on that signal name, it becomes `pending` and the worker resumes it. Otherwise the signal is queued for the next `ctx.signal(name)` call. Terminal runs return `409 run_conflict` (`Run "…" is completed and cannot receive signals.`).

### `POST /api/runs/:id/cancel`

Body: `{ "reason"?: string }` (default `"Run was cancelled."`).

Returns `200`:

```json
{ "run": { "status": "cancelled", "error": { "name": "CancelledError", "message": "no longer needed", "…": "…" } }, "immediate": true }
```

- `pending` / `waiting` runs are cancelled immediately (`immediate: true`); their timers will no longer fire.
- `running` runs get `cancelRequested: true` and `immediate: false`; the in-flight execution is aborted at the next durable boundary and the run is persisted as `cancelled` with the reason.
- Terminal runs return `409 run_conflict` (`Run "…" is already completed.`).

### `GET /api/runs/:id/transcript`

Returns normalized chat transcripts for every agent/lifecycle session in the run. Live-fetches while an operation is running (or when no durable snapshot exists) and otherwise serves the journaled snapshot. Unknown run → `404 run_not_found`.

```json
{
  "runId": "run_abc",
  "runStatus": "running",
  "transcripts": [
    {
      "sessionID": "ses_123",
      "seq": 1,
      "operationSeqs": [1],
      "kind": "agent",
      "name": "agent",
      "operationStatus": "running",
      "active": true,
      "updatedAt": 1798020004000,
      "transcript": {
        "sessionID": "ses_123",
        "status": "running",
        "updatedAt": 1798020004000,
        "totalMessages": 2,
        "truncated": false,
        "messages": [
          {
            "id": "msg_u",
            "role": "user",
            "createdAt": 1798020000000,
            "parts": [{ "type": "text", "text": "Create out.txt and reply DONE" }]
          },
          {
            "id": "msg_a",
            "role": "assistant",
            "agent": "general",
            "model": "opencode-go/deepseek-v4.1-flash",
            "createdAt": 1798020001000,
            "finish": "tool-calls",
            "parts": [
              { "type": "reasoning", "text": "I should write the file." },
              {
                "type": "tool",
                "id": "call_1",
                "name": "write",
                "status": "completed",
                "input": { "path": "/tmp/out.txt", "content": "hi" },
                "output": "Wrote out.txt",
                "durationMs": 480
              }
            ]
          }
        ]
      }
    }
  ]
}
```

- `kind` is `agent` or `lifecycle`. `active` is true while an operation for the session is running. `operationSeqs` lists all operations sharing the session (e.g. `[0, 1]` for lifecycle start + durable wait in `durflow/lifecycle-run`), and `lifecycleRunId` is included when known.
- `transcript.status` is `running`, `idle` or `error` (derived from the last assistant entry unless the op is active). Tool `status` values: `streaming`, `running`, `completed`, `error` (or other provider states). `durationMs` is present when created/ran/completed timestamps allow it.
- `totalMessages` counts conversation messages before truncation; `truncated` is true when older messages/parts were dropped to stay within bounds (≤200 messages, ~600 KB serialized, 12 KB per part/input/output string).
- Runs without agent/lifecycle operations return `transcripts: []` (200).

### `GET /api/lifecycle/runs/:id/transcript`

Returns the chat transcript for the OpenCode session bound to a lifecycle run (`run.sessionID`). Reads live `session.context` through the OpenCode lifecycle bridge.

```json
{
  "lifecycleRunId": "lc-20261223-abc",
  "sessionID": "ses_lc",
  "lifecycleStatus": "active",
  "phase": "build",
  "updatedAt": 1798020005000,
  "transcript": { /* AgentTranscript, same shape as above */ }
}
```

Errors: `400 invalid_run_id`, `404 lifecycle_not_found` (unknown run), `404 session_not_found` (run has no session id yet), `501 transcript_unavailable` (file-only server without OpenCode session access or `session.context` read failure), `405` non-GET.

### `GET /api/runs/:id/events` (SSE)

Server-Sent Events stream of run events.

- Replays events with id greater than `after` query parameter or the `Last-Event-ID` header (default `0`).
- Each event: `id: <eventId>`, `event: durflow`, `data: <EventRecord JSON>`.
- Sends `retry: 2000` first and `: ping` comments every 15 seconds.
- Closes automatically after a terminal event (`run.completed`, `run.failed`, `run.cancelled`).
- Unknown run ids return `404 run_not_found` before the stream starts.

```bash
curl -N http://127.0.0.1:4319/api/runs/deploy_v1/events
```

## Lifecycle integration endpoints

These endpoints expose [`opencode-lifecycle`](https://github.com/CodyEdwin/opencode-lifecycle) runs. Reading works from on-disk artifacts (`.opencode/lifecycle/runs/<id>/state.json`, honoring `artifactDir` in `.opencode/lifecycle.json`) with lifecycle 0.2.0+. Starting requires `opencode-lifecycle >= 0.3.0` with its cross-plugin RPC contract.

### `GET /api/lifecycle/runs`

```json
{
  "runs": [ /* LifecycleRunSummary[] newest updated first */ ],
  "total": 2,
  "counts": { "total": 2, "active": 1, "awaiting-approval": 1, "paused": 0, "blocked": 0, "done": 0, "abandoned": 0 },
  "canStart": true,
  "artifactDir": "/path/to/project/.opencode/lifecycle"
}
```

Each `LifecycleRunSummary` contains `id`, `title`, `goal`, `status` (`active|awaiting-approval|paused|blocked|done|abandoned`), `phase` (`plan|build|verify|debug|review|release|operate`), `target` (`implemented|released|operated`), `autonomy` (`guided|autopilot`), `sessionID?`, `statusReason?`, `createdAt?`, `updatedAt?`, `finishedAt?`, `pendingApproval?`, `phases: [{ id, label, state: "done"|"current"|"pending" }]`, optional `debug: { round?, symptom?, rootCause?, reproduction?, fixPlan? }`, and `progress`:

```json
{
  "tasksDone": 1, "tasksDoing": 1, "tasksTodo": 1, "tasksSkipped": 0, "tasksTotal": 3,
  "criteriaMet": 1, "criteriaTotal": 2,
  "evidenceCount": 2, "evidencePassed": 1, "evidenceFailed": 1,
  "findingsOpen": 1, "findingsTotal": 2,
  "decisions": 1, "transitions": 2, "debugRounds": 0
}
```

`canStart` is `true` when the OpenCode host exposes both cross-plugin RPC and session creation and the lifecycle bridge can reach its RPC; otherwise it is `false` (read-only). Missing or malformed lifecycle files are ignored.

### `POST /api/lifecycle/runs`

Starts an `opencode-lifecycle` run in a new background OpenCode session. Body fields:

| Field | Type | Description |
| --- | --- | --- |
| `goal` | string (required) | Non-empty goal for the Lifecycle run. |
| `target` | `implemented` \| `released` \| `operated` | Definition of done; default `released`. |
| `autonomy` | `autopilot` \| `guided` | Default `autopilot`. Autopilot uses a single autonomous agent and no approval prompts. |
| `title` | string | Optional run/session title (session title becomes `Lifecycle: <title>`). |

Returns `201`:

```json
{
  "runId": "lc-20261223101500-abcd",
  "sessionID": "ses_bg_…",
  "run": { /* LifecycleRunSummary */ },
  "message": "Started lifecycle run lc-…",
  "existing": false
}
```

Errors: `400 invalid_body` (bad types/missing goal/unknown fields), `400 lifecycle_invalid` (invalid target/autonomy), `409 lifecycle_conflict` (session already has a Lifecycle run with a different goal), `501 lifecycle_unavailable` (lifecycle plugin/RPC unavailable), `500 lifecycle_error` (RPC/start failed; any created session is cleaned up best-effort).

### `GET /api/lifecycle/runs/:id`

Returns `{ run, summary, artifacts, artifactDir }` where `run` is the normalized `state.json` (session, goal, tasks, criteria, evidence, findings, decisions, transitions, debug data, …), `summary` is the computed `LifecycleRunSummary`, and `artifacts` maps known Markdown files (`brief.md`, `plan.md`, `tasks.md`, `decisions.md`, `verification.md`, `debug.md`, `review.md`, `release.md`, `operate.md`, `handoff.md`) to their text content (≤128 KiB each).

Errors: `400 invalid_run_id` (unsafe characters), `404 lifecycle_not_found`, `405 method_not_allowed`.

## Event types

Timeline events emitted by the runtime include:

- Run lifecycle: `run.created`, `run.started`, `run.resumed`, `run.reclaimed`, `run.suspended`, `run.released`, `run.completed`, `run.failed`, `run.cancelled`.
- Operations: `step.started`, `step.retrying`, `step.completed`, `step.failed` (these cover all operation kinds; the event `data.kind` is `step`, `generate`, `agent` or `lifecycle`), `timer.scheduled`, `timer.fired`, `signal.waiting`, `signal.received`, `signal.consumed`.
- Cancellation: `cancel.requested`.
- User logs: `log`.

The exact set may grow; clients should ignore unknown event types. Every event payload includes a `seq` or `runId` where relevant and `createdAt` is a Unix epoch millisecond timestamp.

## CORS, headers and shutdown

- Responses include `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Access-Control-Allow-Origin: *` with `GET, POST, OPTIONS` for browser tooling.
- `OPTIONS` requests return `204`.
- `POST /api/workflows/reload` is available whenever the server is started by the plugin; a standalone server without a reload callback returns `501`.
- Closing the server ends SSE connections promptly and stops accepting new requests. The `durflow` CLI handles the API being down with a clear connection error and exit code `1`.
- The API has **no authentication**; keep `host` at `127.0.0.1` unless you place it behind your own proxy/auth.
