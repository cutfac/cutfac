# AGENTS.md

Cutfac: a local-first short-form video studio with a native GPU desktop UI, local HTTP API, and stdio MCP server — built 100% in Blood.

## Product

- First principle: natural, agent-first UX. The user's agent gets what it needs (workspace state, open feedback, problems and how to fix them) through the MCP tools it already calls.
- Core features: video/storyboard editing and plain-file workspace management (`cutfac.yaml`, `brief.md`, `about.md`, `items/<id>/item.yaml`, `formats/`, `learned/`).
- Workspace files are the source of truth. Do not add a database without a demonstrated need.
- The core (`packages/core`) stays domain-agnostic and free of HTTP, MCP, and UI concerns.

## Open source

- This repository is open-source and public. Keep business information out of tracked files, commit messages, and PR text.
- Write business notes in `docs/business/`, which `.gitignore` keeps out of the repository.

## Engineering (Blood)

- Toolchain: Blood `0.0.22` (`workspace.blood`).
- Workspace layout:
  - `packages/core/` (`cutfac.core`): schemas, root-escape-guarded `Workspace`, filename slug/hash, line timing, items, planning canvas, composition.
  - `packages/mcp/` (`cutfac.mcp`): JSON-RPC 2.0 stdio MCP server.
  - `packages/server/` (`cutfac.server`): localhost-guarded HTTP/1.1 API server.
  - `packages/ui/` (`cutfac.ui`): native GPU desktop UI (`pkg/ui` + `pkg/ui/app`).
  - `packages/cli/` (`cutfac`): single native binary entrypoint (`cutfac.main`) and benchmarks.
- All workspace filesystem access goes through `cutfac.core.Workspace` and its `resolve` root-escape guard.
- File/folder names derived from ids or titles use `cutfac.core.slugify` or `cutfac.core.file_key` (safe for 255-byte APFS/ext4 limits with Korean/UTF-8 text).
- Use Blood's `needs { ... } fails { ... }` and `provide { ... }` for effects and deterministic testing (`std.sys.MemFs`, `std.sys.Clock.Fixed`, property-based tests with `std.Tape`).
- Before finishing:
  - `blood check`
  - `blood test`
  - `blood lint packages/core packages/mcp packages/server packages/ui packages/cli`
  - `blood build cutfac.main -o ./target/cutfac`
- Work directly in this checkout. Commits use Conventional Commits and stay atomic.
