# Contributing to Durflow

Thanks for helping improve `opencode-durflow`! Issues and pull requests are welcome.

## Development setup

```bash
git clone https://github.com/CodyEdwin/opencode-durflow.git
cd opencode-durflow
bun install
bun run typecheck && bun test && bun run build
```

See [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for architecture, test strategy, live OpenCode validation and release steps.

## Guidelines

- **Keep the package zero-dependency at runtime.** Production code may only use Node/Bun built-ins and relative imports. Dev-only tooling belongs in `devDependencies`.
- **Preserve durability invariants.** Every durable call must journal through `RunContext`; completed operations must never re-execute on replay; changes must not break existing journals. If you change replay semantics, add migration/version handling and tests.
- **Strict TypeScript.** `bun run typecheck` must pass with no errors. Avoid `any` where a precise type is practical; validate untrusted JSON at API boundaries.
- **Write tests with every change.** Use the closest test file (see `docs/DEVELOPMENT.md`). Tests must be deterministic and network-free; use `FakeClock`, `FakeHost` and temp directories. For bugs, add a failing regression test first.
- **Feature-detect OpenCode APIs.** `ctx.model`, `ctx.experimental.generate`, `ctx.session`, `ctx.tool`, `ctx.command` and friends vary across OpenCode versions; guard with `typeof … === "function"` and report clear errors instead of crashing setup.
- **Keep docs in sync.** Update `README.md`, `docs/*`, `AGENTS.md`, built-in workflow examples and `CHANGELOG.md` when behavior, config, API or commands change.
- **Follow the existing style.** Small focused modules, clear error messages, JSDoc on public interfaces, no unrelated refactors in feature PRs.
- **Dashboard changes** must keep the UI self-contained (no external network assets), accessible (labels, keyboard-friendly controls, sufficient contrast) and validated by `tests/server.test.ts` (HTML/JS syntax) plus a quick manual look.

## Commit and PR checklist

1. `bun run typecheck` passes.
2. `bun test` passes (new tests included).
3. `bun run build` succeeds; `dist/` is not committed (built by `prepack`).
4. Docs updated and `CHANGELOG.md` entry added under `Unreleased` for user-visible changes.
5. For engine changes, note any compatibility impact on existing SQLite journals and add a migration if needed.
6. For release-affecting changes, run the live OpenCode validation described in `docs/DEVELOPMENT.md`.

## Reporting bugs

Please include:

- OpenCode version (`opencode --version`) and OS/runtime (Node or Bun version).
- Relevant workflow file, run id, and run detail output (`GET /api/runs/:id` or `durflow get <runId> --json`).
- Relevant log lines (`[opencode-durflow]` in `~/.local/share/opencode/log/opencode.log`), with secrets removed.
- Whether the bug reproduces with a built-in workflow.

Do not paste API keys, tokens or sensitive run data into issues.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
