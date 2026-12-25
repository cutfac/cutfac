# Contributing to Cutfac

Thanks for helping. Bug reports, fixes, and ideas are all welcome.

This checkout is a Blood `0.0.22` port in progress, not yet at parity with earlier releases. The
commands below match the current workspace.

## Before you start

- For a bug, open an issue with what you did, what you expected, and what happened. Include your
  OS, your Cutfac version or commit, and which agent you used.
- For a feature or a larger change, open an issue first so we can agree on the approach before you
  write it. Cutfac is agent-first: a feature should work through the tools an agent already calls
  before it gets a button on the board. [AGENTS.md](AGENTS.md) lists the principles we weigh
  changes by.
- A pull request needs an issue we agreed on first, except for typos and small, obvious fixes.
  Pull requests without one are closed, however good they are.
- Report security problems privately, as [SECURITY.md](SECURITY.md) describes, not in an issue.

## Setup

You need [Blood](https://github.com/anomalyco/blood) `0.0.22` and `ffmpeg`/`ffprobe` on `PATH`.
For the macOS build, you need macOS 15 or later on Apple Silicon with Xcode Command Line Tools
16.3 or later, even when you only build the CLI: `packages/cli/package.blood` links the native UI
(`cutfac.ui`). See [README.md#quick-start](README.md#quick-start) for the canonical prerequisites,
install, build, and run guide, and the [Blood v0.0.22 README](https://github.com/anomalyco/blood/blob/v0.0.22/README.md)
for the upstream native UI requirements. [docs/architecture.md](docs/architecture.md) describes
the workspace layout, and the workspace members are listed in [workspace.blood](workspace.blood).

From the repository root, fetch the locked packages and build the native `cutfac` binary:

```sh
mkdir -p target
blood pkg fetch
blood build cutfac.main -o ./target/cutfac
```

To try the CLI, use a fresh disposable workspace:

```sh
ws="$(mktemp -d)" &&
  ./target/cutfac init "$ws" --no-connect &&
  ./target/cutfac overview --workspace "$ws" &&
  ./target/cutfac studio --workspace "$ws"
```

`studio` opens the native GPU desktop UI, `serve` runs the local HTTP API
(`./target/cutfac serve --workspace "$ws" --port 4317`), and `mcp` runs the stdio MCP server
(`./target/cutfac mcp --workspace "$ws"`). Use disposable copies of workspaces for experiments
rather than a real one.

## Checks

Run these from the repository root before you open a pull request:

```sh
blood pkg fetch
blood check
blood test
blood lint packages/core packages/mcp packages/server packages/ui packages/cli
if [ -d packages/desktop ]; then blood lint packages/desktop; fi
blood build cutfac.main -o ./target/cutfac
```

The five-package `blood lint` command is the AGENTS.md baseline; the conditional line also lints
`packages/desktop` when that package is present.

Create `target/` first (`mkdir -p target`) if it is missing. Keep `ffmpeg` and `ffprobe` on
`PATH`. To match CI's media checks, `ffmpeg` must include the `libx264`, `libx265`, and `aac`
encoders and the `setts` bitstream filter. Those are CI's media prerequisites; individual
commands may use only a subset.

Keep tests isolated from the real Claude Code, Codex, or other agent CLIs, `yt-dlp`, and the
network so they stay deterministic and can run anywhere.

## Code

[AGENTS.md](AGENTS.md) has the conventions, and it is also what your coding agent should read.
The main ones:

- Blood `0.0.22` only; the workspace is defined in [workspace.blood](workspace.blood).
- All workspace filesystem access goes through `cutfac.core.Workspace` in
  `packages/core/workspace.blood`, using its `resolve` root-escape guard.
- `packages/core` (`cutfac.core`) stays free of HTTP, MCP, and UI concerns and of anything
  specific to one product or niche.
- Workspace files are the source of truth; do not add a database without a demonstrated need.
- File and folder names derived from ids or titles use `cutfac.core.slugify` or
  `cutfac.core.file_key`, so Korean and other UTF-8 names stay within filesystem limits.
- Use Blood's `needs`, `fails`, and `provide` for effects and deterministic tests
  (`std.sys.MemFs`, `std.sys.Clock.Fixed`, and property-based tests with `std.Tape`).
- Parsing, status mapping, verification, persistence, and composition or media changes come with
  a focused Blood test.
- A new dependency needs a reason, and a quick check of its license, maintenance, and adoption.

Writing your change with an agent is fine. You are still the one who answers for it, so read the
diff and run the checks before you send it, and say in the pull request whether and how you used
one. Pull requests that look generated and unread, or that the author can't explain, are closed
without a detailed review.

`AGENTS.md`, `CLAUDE.md`, and `skills/` are instructions agents follow, and
[skills/cutfac/SKILL.md](skills/cutfac/SKILL.md) is intended for distribution to users' agents.
Change them only when the issue calls for it, and expect a close review.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org) (`fix(board): …`,
  `feat(core): …`) and keep each commit to one change.
- Keep pull requests small. Say what changes and why, and add a screenshot for changes to the
  board.
- This repository is public: keep business information out of tracked files, commit messages, and
  pull request text.

## License

Cutfac is licensed under the [GNU Affero General Public License v3.0](LICENSE) only. Before we can
merge your first pull request, you accept a Contributor License Agreement, adapted from the Apache
Software Foundation's:

- Everyone signs the [Individual CLA](ICLA.md) once. On your first pull request, CLA assistant
  comments with a link; sign there with your GitHub account. It records the version you signed and
  when, and covers every pull request after it.
- If you contribute as part of your job, your employer also signs the [Corporate CLA](CCLA.md) and
  names you in its Schedule A. Write to [legal@cutfac.com](mailto:legal@cutfac.com), and we'll send
  it to sign.

[ICLA.ko.md](ICLA.ko.md) and [CCLA.ko.md](CCLA.ko.md) are Korean translations for reference; the
English text is the agreement. You keep the copyright to your work; the agreement lets Wyverse Labs
ship it under the AGPL and under other terms, such as in the signed Mac app.

The license doesn't cover the Cutfac name, logo or icon. [TRADEMARKS.md](TRADEMARKS.md) says how to
use them and what a fork you distribute should change.
