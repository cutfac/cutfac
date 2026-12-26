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
  <strong>A local-first short-form video studio being ported to <a href="https://github.com/anomalyco/blood">Blood</a> 0.0.22, with a native GPU desktop UI, local HTTP API and stdio MCP server.</strong><br>
  This checkout is a work in progress and is <strong>not at feature parity</strong> with the pre-port Cutfac product.
</p>

> [!WARNING]
> **Work-in-progress port — copies only.** Workspace compatibility is not proven. Do not point this build at an existing or valuable workspace: copy it first and keep backups. Workspace files may be changed, truncated or written in ways that do not round-trip; no safety or compatibility guarantee is made.
>
> At the initial prototype snapshot, `render_composition_mp4` (`009339e7d4:packages/core/media.blood:299`) rendered black frames without scene imagery or captions; its FFmpeg `-y` black placeholder (`009339e7d4:packages/core/media.blood:324-338`) could overwrite an existing output video file without Undo; some UI edits could be memory-only; and richer film/composition data might not round-trip. Later revisions may change those facts; verify the revision you build.

## Quick start

### Prerequisites

- **Toolchain:** Blood `0.0.22`. `workspace.blood` pins the toolchain to `0.0.22`; `package.lock` tracks resolved dependencies. Upstream: [Blood v0.0.22 release](https://github.com/anomalyco/blood/releases/tag/v0.0.22).
- **Native UI:** macOS 15 or later on Apple Silicon (arm64), with Xcode Command Line Tools 16.3 or later.
- **Media:** `ffmpeg` (with `libx264` and `aac`) and `ffprobe` on `PATH` for media commands and rendering. Full CI media checks also require the `libx265` encoder and the `setts` bitstream filter in `ffmpeg`. Captions need nothing else: the Pretendard Bold font ships with the app and Cutfac rasterizes captions itself, with no ImageMagick, Pango, or installed fonts required.

### Install Blood 0.0.22

Download the pinned installer:

```sh
tmp=$(mktemp -d)
curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/v0.0.22/tools/install/install.sh -o "$tmp/install.sh"
```

Inspect `$tmp/install.sh` (for example with `less "$tmp/install.sh"`), then, in the same shell, run:

```sh
sh "$tmp/install.sh" --version 0.0.22
export PATH="$HOME/.blood/bin:$PATH"
blood --version
```

### Build and smoke-test

From the repository root:

```sh
mkdir -p target &&
  blood pkg fetch &&
  blood check &&
  blood build cutfac.main -o ./target/cutfac &&
  ws="$(mktemp -d)" &&
  ./target/cutfac init "$ws" --no-connect &&
  ./target/cutfac overview --workspace "$ws"
```

`overview` prints the workspace as JSON. `--no-connect` protects agent configs by preventing `init` from writing `.mcp.json`, `opencode.json` and `.agents/mcp_config.json`. At the initial snapshot `009339e7d4`, `init` without `--no-connect` wrote those workspace files and could overwrite existing ones even when the workspace already existed; later revisions may differ.

### Run an entry point

With `ws` still set in the same shell, run one of these commands at a time. Each runs in the foreground; use separate terminals to run more than one, and set `ws` again in any new terminal (for example `ws=/path/to/workspace`).

```sh
# Native desktop studio (GPU window; macOS Apple Silicon)
./target/cutfac studio --workspace "$ws"

# Local HTTP API; loopback by default; no authentication.
./target/cutfac serve --workspace "$ws"

# MCP server over stdio for an MCP client (not HTTP and not a UI)
./target/cutfac mcp --workspace "$ws"
```

- `studio` opens the native Blood UI window.
- `serve` runs the local HTTP API on `127.0.0.1:4317` by default, with no authentication; keep it on loopback. At snapshot `009339e7d4`, `/` was a status page, not a web board; later revisions may add browser support.
- `mcp` speaks MCP over stdin/stdout; connect it from an MCP client, not a browser.

Run `./target/cutfac --help` for the commands and flags in this build; they are defined in [`packages/cli/main.blood`](packages/cli/main.blood).

## Development

Follow [AGENTS.md](AGENTS.md). From the repository root, the checks are:

```sh
blood pkg fetch
blood check
blood test
blood lint packages/core packages/mcp packages/server packages/ui packages/cli
if [ -d packages/desktop ]; then blood lint packages/desktop; fi
blood build cutfac.main -o ./target/cutfac
```

Reference documentation:

- [docs/architecture.md](docs/architecture.md) — architecture, package boundaries and workspace layout
- [docs/templates.md](docs/templates.md) — template/format folder layout
- [docs/compositions.md](docs/compositions.md) — editable-film model and editing workflows
- [docs/ui.md](docs/ui.md) — board UI behavior and interaction notes
- [docs/onboarding.md](docs/onboarding.md) — onboarding flow
- [docs/desktop.md](docs/desktop.md) — desktop details, including logs, feedback, updates and dictation
- [CONTRIBUTING.md](CONTRIBUTING.md) — contribution process
- [AGENTS.md](AGENTS.md) — engineering rules for this repository
- [SECURITY.md](SECURITY.md) — reporting a security problem

Some documents (for example [docs/desktop.md](docs/desktop.md)) still describe the pre-port Bun/Electron/React application. Treat those sections as design reference for intended behavior unless the Blood source and tests confirm them in this port.

## License

Cutfac is licensed under the **GNU Affero General Public License v3.0 only (AGPL-3.0-only)**; see [LICENSE](LICENSE).

The Cutfac name, logo and icon are trademarks of Wyverse Labs and are not covered by the license. A distributed build or fork must use its own name and icon; see [TRADEMARKS.md](TRADEMARKS.md) for what is allowed and how to make a fork.

## Pre-port reference (earlier Cutfac application)

This section describes the pre-port Cutfac application (commit `680c47787e`): the product behavior, workflows, agent requirements and privacy rules of the earlier app. It is not the current Blood 0.0.22 port.

### Product behavior

- **Plan on a canvas.** Start blank, sketch storyboard cuts and tag arrows as **Camera**, **Subject** or **Entrance**. Try three variations at once and combine cuts from different rows. Detach the canvas beside the editor and drag references both ways.
- **Point at what to change.** Select a range or draw a box on the video, then say what to change.
- **Keep just part of a version.** Take the opening from your agent's version and keep your own ending. If edits overlap, preview them and choose what to keep. One Undo reverses the whole step.
- **Reference any video or cut.** Drag a video, a selected range, a storyboard cut or a saved version into a request. Pin a video under **Always reference** to include it every time.
- **One board, one tab per video.** Switch tabs without losing your place or an unfinished request.
- **Instant previews.** Cutfac reuses unchanged scenes and shows Undo and Redo immediately. Timeline thumbnails include captions, images and shapes before export.
- **Playback and export.** Playback follows source frames on supported clips, even at a different speed. Exports use RGB fades and convert HDR to SDR to better match the preview.
- **Templates from any link.** Turn a post, a repo or an Agent Skill into a reusable template.
- **Teach it your product.** Paste a link or pick a folder, and every video after fits it.
- **Your own agent.** Run Claude Code, Codex, OpenCode or Google Antigravity on your machine through the built-in MCP server.
- **Plain files.** A workspace is folders and YAML, so Git, Finder and your editor all work.
- **English and Korean.**

### Workflows and key bindings

- Open a video in its own tab. To plan it first, sketch on the canvas, select a few cuts and choose **Try 3 variations**. Pick your favorites across rows and choose **Combine into new row**. Detach the canvas to see which cut is playing as you edit.
- Drag across the timeline to pick a part or draw a box on the video. Type what should change.
- For a reference, drag a cut from the canvas or a clip from another video into the message box. Pin a reference under **Always reference** to include it in every request for the video you're editing.
- Choose how many versions to make next to the message box. Your agent gets the clip, marked frame and timecodes, edits the file and streams its steps into the chat. Compare the takes, then keep a whole version or select just the range you want. Your edits elsewhere stay in place.
- With an editable film (see [docs/compositions.md](docs/compositions.md)), double-click a caption to change its text, size or color. Drag it into place and apply the change. On an existing video, **Add caption** creates an editable overlay and keeps the original file.
- Select a range and draw a box on its caption, send the request "Make this caption shorter", and the agent edits the video while its steps stream into the chat. Then the before and after play side by side, and you choose **Keep** to retain the edit.
- While the agent works, press Enter to steer the current edit or answer a question in your own words. Press Command-Enter (Ctrl-Enter on Windows and Linux) to queue a separate request. Switch the two shortcuts in Settings → Chat. OpenCode and Antigravity (ACP) queue follow-up edits until the current one finishes. Answer questions and approve tools directly in the chat.
- When the empty chat box suggests a follow-up, press Tab or click the Tab key in the box to edit it before sending. Press Esc to dismiss it, or start typing your own message.
- When a video renders scene by scene, you can edit a finished scene while the others render. Apply the edits to the full video once rendering finishes. Open version history in the toolbar to preview or restore a saved version. Press `?` for shortcuts.
- In the Mac app, click the microphone or press Control-Shift-M in a request box. Click the check mark to finish, or press Esc to cancel. Review the text and press Enter to send. The app uses the interface language for dictation. You can turn off AI correction in Settings → Dictation.

### Agent requirements

- Claude Code, Codex, OpenCode and Google Antigravity run on your machine through the built-in MCP server.
- `init` connects Claude Code (`.mcp.json`), Codex (`codex mcp add`), OpenCode (`opencode mcp add` in the workspace) and Google Antigravity (`.agents/mcp_config.json` in the workspace). Pass `--no-connect` to print setup instructions instead.
- To start with OpenCode, version 2.4.5 or newer is required. Pass `--agent opencode` to `init` or pick a model under OpenCode in the editor. The picker lists models from `opencode models --standalone`, with OpenCode's `-free` entries first. Use `opencode auth login` in a terminal to connect a provider. Board runs use a separate OpenCode configuration and supply the workspace's Cutfac MCP server directly, even with `--no-connect`.
- For Google Antigravity, install `agy` 1.6.0 or newer locally and run `agy login`. Pass `--agent antigravity` to `init` or choose Antigravity in the editor and pick a Gemini model and effort level available to your account. Board runs use `agy acp` with the current workspace's Cutfac MCP server. To import templates, switch to another agent.
- Optional helpers: `yt-dlp` to learn from video links and `whisper` for transcripts.

### Editions, subscription and usage behavior

- The signed Mac app and builds from source were the same code with every feature; nothing was held back from the source. Building it yourself was free under the AGPL-3.0, with no limit. The signed Mac app was available from cutfac.com, was ready to open and kept itself up to date; source builds meant pulling and rebuilding.
- **Pre-port subscription behavior (not a current offer):** the signed Mac app was free for the first 3 videos per Mac, then Pro. Pro renewed monthly or yearly. The pre-port README directed subscribers to the [Polar customer portal](https://polar.sh/wyverselabs/portal) to find their key or cancel their subscription. An existing one-time license kept access to the versions it covered. With either build, you used your own AI account and paid the provider for any billable usage.

### Privacy, telemetry, retention, voice and security

- Your videos and files stay on your disk. No account.
- The Mac app asks once, separately, whether to share error reports and usage statistics with the Cutfac team. It sends only what you choose to share, through PostHog: what failed, and counts like videos made and versions kept, never your videos, prompts or chats. Settings turns each off. Builds from source never send any.
- The Mac app keeps a log in `~/Library/Logs/Cutfac` to help trace problems. It stays on your Mac unless you send it with feedback, and entries older than 7 days are deleted. See [docs/desktop.md](docs/desktop.md).
- Claude Code, Codex, OpenCode and Google Antigravity handle their own provider credentials.
- Dictation runs on your Mac. macOS may download a language pack. By default, when you finish recording with Claude Code or Codex selected, Cutfac sends the new transcript to that agent for proofreading before you send the edit request. This can count toward your plan. OpenCode and Antigravity skip automatic proofreading. Audio stays on the Mac. Turn off automatic correction or choose the copy-paste queue to keep the transcript local too.
- The server listens on `127.0.0.1` unless you pass `--host`, and refuses requests from other websites.
- Learning from a link and sending feedback also use the network. The Mac app checks for updates and sends what you agreed to share. With a license key, it checks the key with cutfac.com, along with a hash of this Mac's hardware ID and its name, so the key counts the Macs it's activated on.
- Learn only from videos you're allowed to download.
- See [SECURITY.md](SECURITY.md) to report a problem.

### Pre-port screenshots

**Board:** video covers with their status and template, including a pending choice between two versions of a headline.

![Pre-port board screenshot: video covers with statuses, templates, and a pending headline choice](.github/assets/board.png)

**Editor:** a request about the headline, the agent's reply in chat, and two versions ready to compare.

![Pre-port editor screenshot: a request, an agent reply, and two versions to compare](.github/assets/editor.png)

**Templates:** a garden scene template with its source and license, and styles with previews.

![Pre-port templates screenshot: a template with source and license, and style choices with previews](.github/assets/templates.png)

<sub>Demo footage from Pexels by Tuğba, RDNE Stock project, Santiago Peña Bossano, Annushka Ahuja, Oksana Kyzyma and Sergei Starostin.</sub>
