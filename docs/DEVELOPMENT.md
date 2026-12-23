# Development

## Prerequisites

- [Bun](https://bun.sh) (used for tests, bundling and the repo workflow) — latest stable.
- Node.js 22.5+ if you want to run the built artifacts with Node (`node:sqlite` is required).
- OpenCode with plugin support (`opencode --version`) for live validation.
- Optional: `gh` (GitHub CLI) and an npm token for releases.

## Setup

```bash
git clone https://github.com/CodyEdwin/opencode-durflow.git
cd opencode-durflow
bun install
```

`package.json` has **no runtime dependencies**; dev dependencies are TypeScript, Bun/Node types, `@opencode/plugin` (type-only imports), and `playwright-core` for optional browser checks. The bundled `dist/plugin.js` and `dist/cli.js` are self-contained and import only Node/Bun built-ins.

## Commands

```bash
bun run typecheck   # tsc --noEmit, strict mode, src + tests
bun test            # deterministic test suite (no network)
bun run build       # bundle dist/plugin.js + dist/cli.js and emit .d.ts files
bun run build:types # declarations only
```

Run all three before committing. Tests use temporary directories and fake clocks/hosts; total runtime is a few seconds. `bun test tests/runtime.test.ts` etc. run individual files. `bun test --watch` works during development.

Optional browser sanity check (Playwright is only a dev dependency; install a Chromium build with `bunx playwright install chromium` if needed):

```bash
bun run build
# run a local smoke test or load a fixture server, then use playwright-core
# against the pointed Chromium executable to screenshot / and #/runs/<id>.
```

## Repository layout

```
src/
  config.ts             configuration defaults, loading, schema
  version.ts            PLUGIN_ID / PLUGIN_VERSION / TOOL_NAME
  plugin.ts             OpenCode plugin entry + public library exports
  cli.ts                durflow CLI
  server.ts             embedded HTTP API, SSE, dashboard serving
  ui/dashboard.ts       self-contained Temporal-style dashboard (HTML/CSS/JS strings)
  integrations/
    lifecycle.ts        opencode-lifecycle reader/bridge/RPC contract + durable ctx.lifecycle helpers
  core/
    errors.ts           error hierarchy + serialization
    types.ts            journal/run/event record types
    store.ts            SQLite schema, migrations, repositories, leases
    context.ts          deterministic replay context and durable primitives
    runtime.ts          scheduler, worker leases, recovery, run API, events
  host/
    types.ts            DurflowHost interface, model spec parsing
    extract.ts          OpenCode context/message extraction (reply, usage)
    transcript.ts       chat transcript normalization/bounds + text formatter
    opencode.ts         OpenCode host adapter (models, sessions, live transcript)
  workflows/
    types.ts            defineWorkflow + WorkflowContext types
    builtin.ts          built-in demo workflows
    loader.ts           workflow file discovery/import/validation
bin/durflow             portable shell launcher (bun or node)
tests/                  deterministic tests + fakes
docs/                   architecture, workflows, API, development
examples/               example config + workflows
```

## Testing strategy

All tests run without network access and are deterministic.

| Test file | Covers |
| --- | --- |
| `tests/store.test.ts` | Schema/migrations, transactions, run/op/signal/event repositories, dedupe, counts, list filters, claim/lease/reclaim queries, persistence across reopen. |
| `tests/runtime.test.ts` | Run creation/validation, background execution, replay memoization, crash recovery/lease reclaim, retries/backoff/timeouts/checkpoints, durable timers, signals, cancellation, non-determinism detection, workflow registry, event subscriptions, `stop({abort})` release-and-resume, drain. |
| `tests/lifecycle.test.ts` | opencode-lifecycle artifact reader/summaries/phase chains/artifacts/custom `artifactDir`, option normalization, file bridge, OpenCode RPC+session bridge (start/idempotency/errors/session cleanup, transcript reading), durable `ctx.lifecycle.start/wait` (checkpoints, retries, crash resume without duplicate session, timeout, cancel, missing bridge), live transcript aggregation for active lifecycle sessions and built-in `durflow/lifecycle-run`. |
| `tests/transcript.test.ts` | Chat transcript normalizer (real OpenCode context shapes: user/assistant text/reasoning/tool streaming/running/completed/error, usage, synthetic/system/compaction, caps/truncation, errors), `formatTranscriptText`, OpenCode host `readSessionTranscript`, SQLite migration 2/persistence, agent poller live snapshots and fallback after completion. |
| `tests/context.test.ts` | Replay context primitives in isolation: memoized steps, attempts, signals, sleep, logs, cancellation, non-determinism errors. |
| `tests/host.test.ts` | Model spec parsing, OpenCode host model resolution (default + explicit + variant), `generateText`, child session create/prompt idempotency/wait/context extraction, usage aggregation, error wrapping. |
| `tests/loader.test.ts` | Discovery depth/extensions/exclusions, import cache busting, export shapes, validation errors, duplicate names, built-in merge/user override, reload. |
| `tests/server.test.ts` | REST endpoints (including `/api/runs/:id/transcript` and `/api/lifecycle/runs/:id/transcript`), validation errors, status codes, SSE replay/live/auto-close, dashboard HTML and JS syntax/transcript UI hooks, security headers, port fallback, shutdown. |
| `tests/plugin.test.ts` | Plugin setup with a fake OpenCode plugin context: tool + command registration, status/ui/workflows/reload/start/list/get/signal/cancel/lifecycle/transcript tool actions, `/durflow` command relay (including `/durflow lifecycle`, `/durflow transcript`, `/durflow lifecycle-transcript`), generate/agent through the plugin host, lifecycle RPC/API + UI through the plugin (with RPC and read-only fallback), built-in `durflow/lifecycle-run`, load errors, `ui:false`, cleanup. |
| `tests/cli.test.ts` | CLI help/version/argument errors plus every subcommand against a real test API server (json/human output, wait/timeout, signal, cancel, lifecycle/lifecycle-start, transcript/lifecycle-transcript, failures, unreachable server). |
| `tests/config.test.ts` | Config defaults, file loading, option overrides, clamping, invalid file fallback, schema. |

Helpers: ``tests/helpers.ts` provides `FakeClock`, `FakeHost`, `createTestRuntime`, `tempProject`, `tempDir`, `waitFor`, and `seedRun`. `tests/fake-opencode.ts` implements the OpenCode plugin surface used by `plugin.ts` (model, generate, session, tool/command transforms, cross-plugin `rpc` with a fake lifecycle start, location/options) and records calls.

Guidelines for new tests:

- Never rely on wall-clock sleeps for correctness; use `FakeClock` + `runtime.drain()` where possible. For integration tests that use a real server, poll with `waitFor`.
- Assert on durable state read back from SQLite/API and on host call logs, not on internal implementation details.
- Add a regression test for every bug fix in the closest layer.
- Keep tests isolated in fresh temp directories; clean up servers/runtimes in `finally`.

## Live OpenCode validation

The test suite uses fakes; every release should also be exercised inside real OpenCode using its configured model (here OpenCode Go):

1. Build the package: `bun run build`.
2. Create a throwaway project and configure OpenCode to load the local checkout:

   ```bash
   mkdir -p /tmp/durflow-live/.opencode/durflow/workflows
   cd /tmp/durflow-live
   git init -q -b main && git config user.name Test && git config user.email test@example.com
   cat > opencode.json <<'EOF'
   { "plugins": ["/home/reich/projects/opencode-durflow"] }
   EOF
   cat > .opencode/durflow.json <<'EOF'
   { "port": 4329, "pollIntervalMs": 50, "leaseMs": 5000 }
   EOF
   git add . && git commit -qm init
   ```

3. Start an OpenCode server session for that directory (or run OpenCode interactively and check the log `~/.local/share/opencode/log/opencode.log` for `[opencode-durflow] Durflow runtime started`).
4. Verify:
   - `curl http://127.0.0.1:4329/api/health` returns `ok: true` and version.
   - The dashboard at `http://127.0.0.1:4329/` renders (workflows/runs pages, modal, run detail).
   - A custom workflow file is discovered; start `durflow/approval` or your workflow, observe `waiting`, approve via `POST /api/runs/:id/signal`, and confirm completion and output.
   - `durflow/generate` returns model text from the OpenCode Go default model (`opencode-go/deepseek-v4.1-flash` or whatever is configured).
   - `durflow/agent` creates a real child session (`Durflow <runId> step 0`), completes the prompt (including tool use if permissions allow), and returns `sessionID`/`usage`.
   - Reload picks up edited workflow files; a broken file shows load errors without breaking healthy workflows.
   - Stop OpenCode and restart it against the same project: the SQLite journal persists runs; a pending/in-flight run resumes (and a waiting run can still be approved) after restart. `close({abort:true})` releases in-flight runs as pending.
5. Lifecycle integration (when the local `opencode-lifecycle` checkout has 0.3.0 built): add it to the project's `opencode.json` `plugins` alongside Durflow (or use the published `opencode-lifecycle` 0.3.0). Enable only one copy of `opencode-lifecycle` — a global `"opencode-lifecycle"` plugin entry plus a project local path with the same plugin id causes OpenCode to skip one copy, so the 0.3.0 RPC may not register. Start an OpenCode session and verify:
   - `GET /api/lifecycle/runs` returns `canStart: true` and existing runs; the dashboard **Lifecycle** nav shows list/detail/artifacts.
   - `POST /api/lifecycle/runs` (or `durflow lifecycle-start "<goal>" --target implemented`) creates a run, prompts a background OpenCode child session, and a lifecycle run appears in `.opencode/lifecycle/runs/`.
   - Starting `durflow/lifecycle-run` with a short `timeoutMs` starts a lifecycle run via durable `ctx.lifecycle.start`, polls via `ctx.lifecycle.wait`, and completes with status/phase/artifacts (timeout path is fine for live validation; unit tests cover completion).
   - With lifecycle RPC removed/older version, the Lifecycle view still lists existing runs read-only and start returns a clear `lifecycle_unavailable`/501 error.
   - **Live agent chat:** start an agent workflow (`durflow/agent` with a multi-tool prompt) or a Lifecycle run and poll `/api/runs/:id/transcript` (or `/api/lifecycle/runs/:id/transcript`) every ~300ms while it runs; confirm messages/tool states/text grow in progress, not only at the end. Open the dashboard run detail **Agent activity** tab (and Lifecycle detail **Agent activity** panel) in a browser: verify the LIVE badge, streaming reasoning/text, tool cards/input/output, chat session tabs, auto-follow and preserved expanded details; take screenshots. Verify `durflow transcript <runId>` / `durflow lifecycle-transcript <lcId>` from the packed CLI and `action: "transcript"` through the tool.
6. Global install check for releases: add `"opencode-durflow"` to `~/.config/opencode/opencode.json` `plugins` (and `"opencode-lifecycle"` 0.3.0 if integrating) and verify the plugin loads in OpenCode.

## Manual API smoke test

```bash
curl -s http://127.0.0.1:4319/api/health
curl -s http://127.0.0.1:4319/api/workflows
curl -s -X POST http://127.0.0.1:4319/api/runs -H 'Content-Type: application/json' \
  -d '{"workflow":"durflow/echo","input":{"message":"smoke"}}'
curl -s http://127.0.0.1:4319/api/runs/<id>
curl -sN http://127.0.0.1:4319/api/runs/<id>/events
```

## Release checklist

1. Update `PLUGIN_VERSION` in `src/version.ts` (single source of truth) and the version in `package.json`; update `CHANGELOG.md`. For the lifecycle RPC contract, also release `opencode-lifecycle` 0.3.0 (or newer) from its own repository together with Durflow.
2. Keep docs (`README.md`, `docs/*`, `AGENTS.md`, `examples/`) in sync with behavior.
3. Run `bun run typecheck && bun test && bun run build`.
4. Run the live OpenCode validation above.
5. Verify the packed artifact includes everything needed:

   ```bash
   bun pm pack --dry-run   # or: npm pack --dry-run
   ```

   Expect 38 files: `dist/` (bundles + declarations), `bin/durflow`, `docs/`, `examples/`, `README.md`, `AGENTS.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE`, `package.json` — and no source, tests, or config files.
6. Commit, tag `vX.Y.Z`, push to GitHub (`CodyEdwin/opencode-durflow`), create the GitHub release.
7. Publish to npm: `bun publish --access public` (or `npm publish --access public`). New packages may briefly show a staged placeholder while npm finalizes propagation; confirm `npm view opencode-durflow version` reports the release.
8. Install from the registry (e.g. `opencode-durflow@X.Y.Z` in global `opencode.json`) and verify the plugin loads and `/api/health` reports the version.
9. Record evidence in the lifecycle run and update project memory.

## CI

`.github/workflows/ci.yml` runs `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, and `bun run build` on pushes and pull requests. `.github/workflows/publish.yml` runs on `v*` tags (and manual dispatch), publishes to npm when `NPM_TOKEN` is configured, and skips publish cleanly otherwise.
