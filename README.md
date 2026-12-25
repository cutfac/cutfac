<p align="center">
  <a href="https://cutfac.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
      <img alt="Cutfac logo" src=".github/assets/logo-light.svg" width="88">
    </picture>
  </a>
</p>

<h1 align="center">Cutfac</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL%203.0-blue.svg" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/Language-Blood%200.0.22-8B0000" alt="Blood 0.0.22">
  <img src="https://img.shields.io/badge/MCP-server-000000?logo=modelcontextprotocol&logoColor=white" alt="MCP server">
</p>

<p align="center">
  <strong><a href="https://cutfac.com">Cutfac</a> is a local-first short-form video studio with a native GPU desktop UI, local HTTP API, and stdio MCP server — written 100% in <a href="https://github.com/anomalyco/blood">Blood</a>.</strong>
</p>

## Architecture

Cutfac compiles into a **single ~2.3 MB native binary** with zero GC, compile-time ownership, compile-time effect/capability resolution (`needs` / `fails` / `provide`), and no legacy JS/TS/Electron runtime.

| Package | Path | Role |
| --- | --- | --- |
| `cutfac.core` | `packages/core/` | Domain models, root-escape-guarded `Workspace`, YAML/JSON persistence, Unicode/Hangul-safe `slugify`/`file_key`, East Asian & Latin `line_timing`, storyboard canvas ops, composition frame grid |
| `cutfac.mcp` | `packages/mcp/` | JSON-RPC 2.0 stdio MCP server (`2025-11-25`..`2024-11-05`) exposing 10 workspace, item, feedback, brief, format, and line-timing tools |
| `cutfac.server` | `packages/server/` | Localhost-guarded HTTP/1.1 API server (`/api/health`, `/api/workspace`, `/api/items`, `/api/item`, `/api/feedback`, `/api/formats`, `/api/brief`) |
| `cutfac.ui` | `packages/ui/` | Native GPU-rendered desktop studio built on Blood's `pkg/ui` and `pkg/ui/app` (dark theme, TEA state machine, Board / Editor / Storyboard / Brief stages) |
| `cutfac` | `packages/cli/` | Single binary entrypoint (`init`, `studio`, `serve`, `mcp`, `overview`, `items`, `bench`) |

## Quick start

Install [Blood](https://github.com/anomalyco/blood) (`0.0.22`), then:

```sh
blood check
blood test
blood build cutfac.main -o ./target/cutfac

./target/cutfac init ~/my-videos --no-connect
./target/cutfac studio --workspace ~/my-videos
./target/cutfac serve --workspace ~/my-videos --port 4317
./target/cutfac mcp --workspace ~/my-videos
./target/cutfac bench
```

## Performance (Before vs After Blood Rewrite)

Measured on Apple Silicon (`Darwin arm64`) comparing the previous Bun + Effect 4 + Electron/React stack against the native Blood `0.0.22` build:

| Benchmark | Before (Bun / TS / Electron) | After (Native Blood) | Improvement |
| --- | ---: | ---: | ---: |
| CLI cold start (`--help`, median) | 198.70 ms | 6.03 ms | **32.9× faster** |
| CLI `init` workspace scaffold | 227.40 ms | 30.38 ms | **7.5× faster** |
| `slugify` + `file_key` + `fnv1a` (10,000×) | 75.14 ms | 4.10 ms | **18.3× faster** |
| `line_seconds` + `voice_rate` (10,000×) | 6.61 ms | 1.88 ms | **3.5× faster** |
| 50-item workspace scan (cold) | 31.84 ms | 1.70 ms | **18.7× faster** |
| 50-item workspace scan (warm) | 12.41 ms | 1.53 ms | **8.1× faster** |
| MCP stdio full session (50 items, median) | — | 7.81 ms | Sub-10ms cold-to-overview |
| HTTP `/api/health` (median) | — | 0.24 ms | Sub-millisecond |
| HTTP `/api/workspace` (50 items, median) | — | 2.00 ms | 500 req/s |
| Server idle RSS memory | ~80–150+ MB | 7.55 MB | **~10–20× lower RAM** |
| Binary / dist artifact size | 66.34 MB sidecar (136.69 MB dist) | 2.32 MB all-in-one | **28.6× smaller** |
| Incremental typecheck (`blood check`) | Multi-second `tsgo` | 72.99 ms | Instant |
