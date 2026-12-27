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
  <a href="https://cutfac.com/download"><img src="https://img.shields.io/badge/macOS-app-000000?logo=apple&logoColor=white" alt="macOS app"></a>
  <img src="https://img.shields.io/badge/Bun-1.3%2B-000000?logo=bun&logoColor=white" alt="Bun 1.3+">
  <img src="https://img.shields.io/badge/MCP-server-000000?logo=modelcontextprotocol&logoColor=white" alt="MCP server">
</p>

<p align="center">
  <strong><a href="https://cutfac.com">Cutfac</a> is a local-first studio for short-form videos, with a video editing MCP server for Claude Code, Codex, OpenCode and Google Antigravity. Your own coding agent makes them; you point at what to change.</strong>
</p>

<p align="center">
  Download the signed Mac app, or build it yourself from this repository. Both have every feature.
</p>

<p align="center">
  <a href="https://cutfac.com/download"><strong>Download for Mac »</strong></a>
  <br />
  <br />
  <a href="https://cutfac.com">Website</a>
  ·
  <a href="https://cutfac.com/claude-video-editor">Claude video editor</a>
  ·
  <a href="https://cutfac.com/agents">MCP server</a>
  ·
  <a href="https://cutfac.com/changelog">Changelog</a>
  <br />
  <a href="#quick-start">Build from source</a>
  ·
  <a href="https://cutfac.com/engineering">Engineering</a>
  ·
  <a href="docs/architecture.md">Architecture</a>
  ·
  <a href="https://github.com/cutfac/cutfac/issues">Issues</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TikTok-000000?logo=tiktok&logoColor=white" alt="TikTok">
  <img src="https://img.shields.io/badge/Instagram%20Reels-E4405F?logo=instagram&logoColor=white" alt="Instagram Reels">
  <img src="https://img.shields.io/badge/YouTube%20Shorts-FF0000?logo=youtubeshorts&logoColor=white" alt="YouTube Shorts">
  <img src="https://img.shields.io/badge/Claude%20Code-D97757?logo=claude&logoColor=white" alt="Claude Code">
  <img src="https://img.shields.io/badge/Codex-000000" alt="Codex">
  <img src="https://img.shields.io/badge/OpenCode-292524" alt="OpenCode">
  <img src="https://img.shields.io/badge/Google%20Antigravity-4285F4" alt="Google Antigravity">
</p>

<p align="center">
  <img alt="A part of a video and a box on its caption are selected and the request &quot;Make this caption shorter&quot; is sent; Claude edits the video while its steps stream into the chat, then before and after play side by side and the edit is kept" src=".github/assets/demo.webp">
</p>

## Features

- **Plan on a canvas.** Start blank, sketch on storyboard cuts and tag arrows as **Camera**,
  **Subject** or **Entrance**. Try three variations at once and combine cuts from different rows.
  Detach the canvas beside the editor and drag references both ways.
- **Point at what to change.** Select a range or draw a box on the video, then say what to change.
- **Keep just part of a version.** Take the opening from your agent's version and keep your own
  ending. If edits overlap, preview them and choose what to keep. One Undo reverses the whole step.
- **Reference any video or cut.** Drag a video, a selected range, a storyboard cut or a saved version
  into a request. Pin a video under **Always reference** to include it every time.
- **One board, one tab per video.** Switch tabs without losing your place or an unfinished request.
- **Instant previews.** Cutfac reuses unchanged scenes and shows Undo and Redo immediately.
  Timeline thumbnails include captions, images and shapes before export.
- **Playback and export.** Playback follows source frames on supported clips, even at a different
  speed. Exports use RGB fades and convert HDR to SDR to better match the preview.
- **Templates from any link.** Turn a post, a repo or an Agent Skill into a reusable template.
- **Teach it your product.** Paste a link or pick a folder, and every video after fits it.
- **Your own agent.** Run Claude Code, Codex, OpenCode or Google Antigravity on your machine through the built-in MCP server.
- **Plain files.** A workspace is folders and YAML, so Git, Finder and your editor all work.
- **English and Korean.**

<p align="center">
  <img alt="Videos: six covers with their status and template; one waits for you to pick from two versions of its headline" src=".github/assets/board.png">
</p>

<p align="center">
  <img alt="The editor: a request about the headline, Claude's reply in the chat, and two versions ready to compare" src=".github/assets/editor.png">
</p>

<p align="center">
  <img alt="Templates: a garden scene template with its source and license, and three styles to pick from, each with a preview" src=".github/assets/templates.png">
</p>

<sub>Demo footage from Pexels by Tuğba, RDNE Stock project, Santiago Peña Bossano, Annushka Ahuja,
Oksana Kyzyma and Sergei Starostin.</sub>

## Quick start

For the signed Mac app, download it from [cutfac.com](https://cutfac.com). To run it from source,
install [Bun](https://bun.sh) 1.3+ and ffmpeg, then:

```sh
bun install && bun run build
bun src/cli.ts init ~/my-videos                       # make a workspace and connect your agents
bun src/cli.ts serve --workspace ~/my-videos          # open http://localhost:4317
```

`init` connects Claude Code (`.mcp.json`), Codex (`codex mcp add`), OpenCode
(`opencode mcp add` in the workspace) and Google Antigravity (`.agents/mcp_config.json`
in the workspace). Pass `--no-connect` to print setup instructions instead.
Add `yt-dlp` to learn from video links and `whisper` for transcripts.

To start with [OpenCode](https://opencode.ai/docs/) 2.4.5 or newer, pass `--agent opencode`
to `init` or pick a model under OpenCode in the editor. The picker lists models from
`opencode models --standalone`, with OpenCode's `-free` entries first. Use `opencode auth login`
in a terminal to connect a provider. Board runs use a separate OpenCode configuration and
supply the workspace's Cutfac MCP server directly, even with `--no-connect`.

For [Google Antigravity](https://antigravity.google/docs/getting-started/?tab=cli), install
`agy` 1.6.0 or newer locally and run `agy login`. Pass `--agent antigravity` to `init` or
choose Antigravity in the editor and pick a Gemini model and effort level available to your
account. The board runs `agy acp` with the current workspace's Cutfac MCP server. To import
templates, switch to another agent.

## Work from your own agent

Open a workspace in Cutfac Desktop. In **Settings → AI agents**, copy the connection prompt
into your agent, or run `cutfac connect` (`bun src/cli.ts connect` from this checkout).
Use `--agent <name>` to connect just one agent or add `--off` to disconnect it. Restart the
agent and check its MCP list for `cutfac` (`cutfac-dev` from source).

Try: “Call `get_skill` and `workspace_overview` first, then `get_app_state` to see which
video I’m looking at. Work directly with Cutfac’s tools and use `show` to bring me to the edit.”
`show({ id, time: 12.5 })` seeks in seconds; `show({})` brings the app forward.

Each MCP session uses one workspace. An explicit `--workspace` wins, then the nearest workspace
around the agent’s working directory, then the desktop’s active workspace. If you switch away
from a desktop-selected workspace, switch back or reconnect before continuing. File tools
still work in the original workspace when the app is closed. For desktop tools, open that
workspace in the app (`bun run desktop:dev` from source).

## Editing a video

Open a video in its own tab. To plan it first, sketch on the canvas, select a few cuts and choose
**Try 3 variations**. Pick your favorites across rows and choose **Combine into new row**.
Detach the canvas to see which cut is playing as you edit.

Drag across the timeline to pick a part or draw a box on the video. Type what should change.
For a reference, drag a cut from the canvas or a clip from another video into the message box.
Pin a reference under **Always reference** to include it in every request for the video you're editing.

Choose how many versions to make next to the message box. Your agent gets the clip, marked frame
and timecodes, edits the file and streams its steps into the chat. Compare the takes, then keep
a whole version or select just the range you want. Your edits elsewhere stay in place.

With an [editable film](docs/compositions.md), double-click a caption to change its text, size or
color. Drag it into place and apply the change. On an existing video, **Add caption** creates an
editable overlay and keeps the original file.

While the agent works, press Enter to steer the current edit or answer a question in your own
words. Press Command-Enter (Ctrl-Enter on Windows and Linux) to queue a separate request. Switch
the two shortcuts in Settings → Chat. OpenCode and Antigravity (ACP) queue follow-up edits
until the current one finishes. Answer questions and approve tools directly in the chat.

When the empty chat box suggests a follow-up, press Tab or click the Tab key in the box to
edit it before sending. Press Esc to dismiss it, or start typing your own message.

When a video renders scene by scene, you can edit a finished scene while the others render.
Apply the edits to the full video once rendering finishes. Open version history in the toolbar
to preview or restore a saved version. Press `?` for shortcuts.

In the Mac app, click the microphone or press Control-Shift-M in a request box. Click the check
mark to finish, or press Esc to cancel. Review the text and press Enter to send. The app uses
the interface language for dictation. You can turn off AI correction in Settings → Dictation.

## Mac app or from source

Both are the same code with every feature; nothing is held back from the source. Build it yourself
and it's free, with no limit. If you'd rather skip the build, the signed Mac app at
[cutfac.com](https://cutfac.com) is ready to open and keeps itself up to date.

|         | Signed Mac app                                                                       | Built from source                  |
| ------- | ------------------------------------------------------------------------------------ | ---------------------------------- |
| Cost    | First 3 videos free per Mac, then [Pro](https://cutfac.com/pricing)                | Free under the AGPL-3.0, no limit  |
| Setup   | Download it and open it                                                              | Install Bun and ffmpeg, then build |
| Updates | Install themselves                                                                   | Pull and rebuild                   |

Pro renews monthly or yearly. Use the [Polar customer portal](https://polar.sh/wyverselabs/portal)
to find your key or cancel your subscription. If you already own a one-time license, you can keep
using the versions it covers. With either build, you use your own AI account and pay the provider
for any billable usage.

## Privacy

- Your videos and files stay on your disk. No account.
- The Mac app asks once, separately, whether to share error reports and usage statistics with the
  Cutfac team. It sends only what you choose to share, through PostHog: what failed, and counts
  like videos made and versions kept, never your videos, prompts or chats. Settings turns each off.
  Builds from source never send any.
- The Mac app keeps a log in `~/Library/Logs/Cutfac` to help trace problems. It stays on your Mac
  unless you send it with feedback, and entries older than 7 days are deleted
  ([details](docs/desktop.md#logs)).
- Claude Code, Codex, OpenCode and Google Antigravity handle their own provider credentials.
- Dictation runs on your Mac. macOS may download a language pack. By default, when you finish
  recording with Claude Code or Codex selected, Cutfac sends the new transcript to that agent
  for proofreading before you send the edit request. This can count toward your plan. OpenCode
  and Antigravity skip automatic proofreading. Audio stays on the Mac. Turn off automatic
  correction or choose the copy-paste queue to keep the transcript local too.
- The server listens on `127.0.0.1` unless you pass `--host`, and refuses requests from other
  websites.
- Learning from a link and sending feedback also use the network. The Mac app checks for
  updates and sends what you agreed to share. With a license key, it checks the key
  with cutfac.com, along with a hash of this Mac's hardware ID and its name, so the key counts the
  Macs it's activated on.
- Learn only from videos you're allowed to download.

See [SECURITY.md](SECURITY.md) to report a problem.

## Development

```sh
bun run serve -- --workspace <dir>   # API on :4317
bun run dev:web                      # Vite on :5173
bun run desktop:dev                  # the Mac app on live code
bun test && bun run typecheck && bun run lint
```

Built with Bun, Effect v4, React 19, Vite, Tailwind CSS v4, shadcn/ui and Electron.

- [docs/architecture.md](docs/architecture.md): how it fits together, and the workspace layout
- [docs/templates.md](docs/templates.md): the template format
- [docs/desktop.md](docs/desktop.md): the Mac app, updates, releasing and feedback
- [CONTRIBUTING.md](CONTRIBUTING.md): sending a change

## License

[GNU Affero General Public License v3.0](LICENSE). The Cutfac name, logo and icon are trademarks of
Wyverse Labs and aren't covered by the license, so a build you distribute needs its own name and
icon. [TRADEMARKS.md](TRADEMARKS.md) says what's fine and how to make a fork.
