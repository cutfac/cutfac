# Architecture

Cutfac is being ported to Blood `0.0.22`. This overview describes the initial Blood tree at `009339e7d4`; check [`workspace.blood`](../workspace.blood) for current membership and [Quick start](../README.md#quick-start) for install/build/run steps. Until the port is proven, use fresh copies or disposable workspaces only.

## Initial Blood implementation (009339e7d4)

**Toolchain and packages.** `workspace.blood` at this commit pins `toolchain: "0.0.22"` and lists five members (`packages/core`, `packages/mcp`, `packages/server`, `packages/ui`, `packages/cli`) with grants for `Clock` via `http`/`schedule`, `Fs` via `http`/`tls`, and `Fs` + `Net` via `http`/`tls.io`. Package manifests define the boundaries:

| Package | Path | Role and boundary |
| --- | --- | --- |
| `cutfac.core` | `packages/core/` | Domain layer; its manifest depends only on Blood `yaml`. Workspace configuration and path check, schemas, items/feedback/brief, planning/composition/history/format/learned helpers, media helpers, and agent config helpers (including MCP launch configuration in `agents.blood`). Intended separation: no HTTP/UI dependency and no MCP protocol or transport dependency. |
| `cutfac.mcp` | `packages/mcp/` | JSON-RPC 2.0 over stdio, newline-delimited; depends only on `cutfac.core`. |
| `cutfac.server` | `packages/server/` | HTTP/1.1 API (loopback bind by default), status page at `/`, and `/files/*` byte-range serving; depends on `cutfac.core` and Blood `http`. It is the local HTTP API, not the board or SPA. |
| `cutfac.ui` | `packages/ui/` | Native GPU studio on Blood `ui` and `ui.app`; depends on `cutfac.core`, `ui` and `ui.app`. `cutfac studio` opens the native window with Board, Editor, Storyboard, Timeline, Formats and Brief tabs. |
| `cutfac` | `packages/cli/` | Single native binary, entry `cutfac.main`; depends on `cutfac.core`, `cutfac.mcp`, `cutfac.server`, `cutfac.ui` and `ui`. `main` provides `std.sys.Host` and `ui.WindowHost`. |

**CLI.** `packages/cli/main.blood` provides `init`, `studio`, `serve`, `mcp`, `overview`, `items`, `formats`, `learned`, `verify`, `render`, `review`, `undo`, `redo` and `bench`, plus `--help`/`--version`. `--workspace` defaults to `.`. `init` creates `cutfac.yaml`, `brief.md`, `about.md`, `items/`, `formats/` and `learned/`; without `--no-connect` it writes workspace MCP config files (`.mcp.json`, `opencode.json`, `.agents/mcp_config.json`) and prints a `codex mcp add` instruction without running Codex. `serve` defaults to `127.0.0.1:4317`. `render` defaults to output `[9x16] video.mp4`; `review` writes `items/<id>/review/contact.jpg`.

**Studio, server and MCP.**

- `cutfac studio` opens the native GPU window from `packages/ui`; it is not a web SPA.
- `cutfac serve` (`packages/server/server.blood`, `api.blood`) runs the HTTP/1.1 API server (loopback by default). `GET /` is a status page listing the API, not a board. `/api/*` returns JSON (composition saves use optional `expectedRevision` and return `409` when stale); `/files/*` serves workspace files with byte ranges; `/api/events` returns one `text/event-stream` snapshot and closes, not a live watch feed.
- `cutfac mcp` runs newline-delimited JSON-RPC 2.0 over stdin/stdout (server `cutfac` 2.0.0; protocol versions `2025-11-25` default through `2024-11-05`). It handles `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call`; notifications without an id get no response. Tools cover workspace overview, items, feedback, brief, formats, line timing, variants, composition, render, review, verify and learned sources.
- `packages/core/media.blood` invokes `ffmpeg` and `ffprobe` from `PATH`; missing tools become `MediaError.ToolUnavailable` and non-zero exits `MediaError.CommandFailed`. In this initial tree `render_composition_mp4` validates only fps (`1..240`) and writes a black `lavfi` placeholder with libx264 using `ffmpeg -y`; it is not export parity and can overwrite an existing real video with black frames without an automatic undo snapshot.

**Guards and limits.**

- **Workspace path check is lexical only.** Workspace filesystem access is required to go through `Workspace` helpers and `Workspace.resolve(rel)` in `packages/core/workspace.blood`, and the core read/write/exists/mkdir/list helpers call it. It rejects a leading `/` and any `..` segment with `WorkspaceError.PathEscape`, ignores empty/`.` segments, and joins below the workspace root. It does not resolve symlinks and gives no real-path or symlink containment assurance. Error propagation is uneven: loaders such as `load_composition` and `load_planning` (`packages/core/composition_store.blood`) use `?? ""` and return missing/empty data, suppressing `PathEscape`; `/files/*` maps a raised `PathEscape` to `403`; JSON handlers that catch it use their workspace-error reply (not a uniform status contract); MCP handlers that catch `WorkspaceError` report `Path escapes workspace root: ...`.
- **Filenames.** Ids/titles used as filenames go through `slugify` or `file_key` (`packages/core/filename.blood`), designed for UTF-8/Korean text and 255-byte filesystem limits (`file_key` caps keys at 200 bytes).
- **Host filtering is not network or Origin security.** `serve` binds `127.0.0.1:4317` by default; keep the loopback bind unless network exposure is intended. `bind_socket_addr` accepts any IP `SocketAddr.parse_ip` accepts, including wildcard `0.0.0.0`/`::`, so it does not block wildcard binding. `is_allowed_host` (`packages/server/api.blood`) filters only the HTTP `Host` header: `localhost`, `127.0.0.1` and `[::1]` with an optional numeric port are accepted, as is the exact non-wildcard bind host; other Host headers get `403`. Localhost names are still admitted on a wildcard bind. There is no Origin/CSRF check or authentication. Requests are capped at 4 MiB (`MAX_REQUEST_BYTES`).
- **MCP protocol limits.** JSON-RPC 2.0 framing and request shape are checked (parse `-32700`, invalid request `-32600`, unknown method `-32601`). Parameter validation is partial: `-32602` is returned only for arguments a handler explicitly rejects (including unknown tools), while malformed optional fields such as `expectedRevision` can be treated as absent by `opt_str_arg` (`packages/mcp/tools.blood`). Tool failures set `isError: true`.
- **Blood effect declarations.** Functions declare `needs`/`fails`; tests provide `std.sys.MemFs` and `std.sys.Clock.Fixed`. `main` provides `std.sys.Host` and `ui.WindowHost`.

**Main workspace paths (snapshot).** `cutfac.yaml` (legacy `factory.yaml` fallback), `brief.md`, `about.md`, `items/<id>/item.yaml`, `items/<id>/references/`, `items/<id>/planning.json`, `items/<id>/composition.json` with pinned `history/compositions/<rev>.json`, `items/<id>/history/history.json` with media snapshots and `variants/`, `items/<id>/review/contact.jpg`, `formats/<id>/`, and `learned/<id>/`.

---

## Pre-port reference contract (680c47787e)

This section preserves the pre-port architecture from commit `680c47787e` as required behavior, protocols, constraints and privacy/legal commitments for the port, not as implemented state. Paths and commands named in this section are historical to `680c47787e`.

### Principles

1. **Agent-first, naturally.** The user's agent is the main user. What it needs (the skill, the
   state of the workspace, what is broken and how to fix it) reaches it through the tools it
   already calls, without the user running setup steps or relaying messages. When Cutfac
   cannot do something itself, it tells the agent what to do and why, in words the agent can act
   on, and the agent asks the user only for decisions and consent.
2. **Local first.** The workspace is a folder on the user's machine and the files are the source of
   truth. Agents edit the same files directly; the server indexes on demand (no database).
3. **Bring your own agent.** Claude Code, Codex, OpenCode and Google Antigravity connect through the
   stdio MCP server and the bundled `cutfac` skill. Cutfac does deterministic work (probe, cuts,
   frames, checks). Agents do interpretation and production.
4. **Pull-based feedback.** Comments left on the board are stored in `item.yaml`. The agent reads
   them with `list_open_feedback`, or the user pastes the board's "copy agent prompt".
5. **Domain-agnostic core.** What was learned, formats, and renderers are workspace data; a niche or product
   belongs to a workspace, never to the core.

**Connecting agents.** Claude Code and OpenCode use the workspace's `.mcp.json` and `opencode.json`.
New standalone Antigravity connections go in the workspace's `.agents/mcp_config.json`, not global
config. Board runs inject Cutfac's server into Antigravity's ACP session with `--run` ownership
and `--no-feedback`, refusing unsafe Cutfac registrations; `agy` also loads its own servers,
plugins, skills, hooks and permission rules, so Cutfac doesn't isolate it or promise a sandbox.
Codex keeps MCP servers in one config, in `CODEX_HOME` or `~/.codex`, which Cutfac changes only with
`codex mcp add` and `remove`. An entry is Cutfac's when it is named `cutfac-` or `content-factory-`
plus a suffix and starts `mcp --workspace <absolute root>`. Each workspace gets one, `cutfac-<slug>`
or, when that is taken, it plus six hex digits of its path's hash; none in a temporary folder.
Cutfac processes take turns through a lock in the temp folder, not shared across `TMPDIR`s. A run
started with Cutfac's launch uses the name connecting would choose, or a `-run` name; one without it
uses the entry registered for this workspace, even under an old name. Runs switch off a server that
a trusted project's `.codex/config.toml` redefines for another workspace.

`cutfac codex-cleanup` lists Cutfac's entries with what it would do and why, and changes nothing;
`--apply` removes the dead ones through `codex mcp remove`, holding the same lock and checking each
entry again just before removing it, and fails if Codex couldn't remove one. An entry is dead when
its workspace is in a temporary folder, even through a link that leads nowhere, or when its folder
or launch script is gone and the folder that held it is still there; a missing folder under a link
that leads somewhere is gone. It keeps an entry on a `/Volumes` drive that isn't connected, one
whose path runs through a link that leads nowhere or a missing folder, and any it can't check.

### Components

| Pre-port path (at `680c47787e`) | Role                                                                                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`                      | Schemas, `Workspace` (every filesystem access, root-escape guarded), items, learning, formats, verification                                                                                   |
| `src/mcp/`                       | MCP tools over the core. Transport-agnostic, stdio today                                                                                                                                      |
| `src/server/`                    | HTTP API on Effect, `/files/*` with byte ranges, SSE change feed from `fs.watch` and agent run streams                                                                                        |
| `web/`                           | React SPA (board, item editor, templates, learn)                                                                                                                                              |
| `electron/`                      | Desktop shell: starts the server as a sidecar and opens the SPA in a window                                                                                                                   |
| `skills/`                        | Agent skill copied into each workspace and kept current on `init`, `serve` and MCP start. A copy the user edited is left alone, and `workspace_overview` tells the agent to offer the new one |

### Workspace layout

```
cutfac.yaml             name, paths, default agent
brief.md                what the videos are for and where they go
about.md                what agents read about the product, audience, and voice, one section per source
learned/<id>/           learned.yaml and a first look: pictures, or a video with frames/, contact.jpg, audio.wav
formats/<id>/           format.yaml, README.md, previews and choice files, optional template/
items/<id>/             item.yaml, brief.md, shotlist.md, [9x16] video.mp4, [9x16] cover.jpg, …
items/<id>/planning.json     optional ideas, scripts, storyboards, drafts and the current choice
items/<id>/history/planning/ production inputs by feedback id
items/<id>/composition.json  optional editable film, with frame-based shots and layers
items/<id>/review/      frames, a contact sheet and cut strips of each video, from review_media
items/<id>/history/     history.yaml: the undo stack and every saved version of the media
.cutfac/previews/       disposable posters, timeline frames and video metadata
.cutfac/segments/       disposable H.264 segments and AAC mixes, keyed by content
```

### Planning a video

The user can go straight to production, bring a script, or start with a blank request for
ideas. A planning session belongs to one item. Suggestions, scripts and storyboards are
versions of that item's plan. Choosing another version keeps the alternatives available.

| Pre-port component | Responsibility |
| --- | --- |
| Planning store | Keep the version tree, current choice, draft tokens and production snapshots. Serialize writes per item across board and MCP processes. |
| Planning result decoder | Decode the agent's result, match it to the request, and apply a complete set of changes to the selected shots. |
| Planning canvas | Place canvas notes, loose cuts, references and storyboard rows, and advance rows when their version changes. |
| `RunRegistry` and feedback | Schedule agent work, stream progress and keep the request and its immutable input in `item.yaml`. |
| `PlanningProvider` | Save any pending edits before dispatch. Send the same selection, references and version through the canvas or chat. Preserve the user's location when a reply arrives late. |
| `storyMachine` and React Flow | XState owns selection, editing, playback and submission. React Flow draws the current version. The canvas mounts in the active window. Its controller and state machine stay in the main window so selection and prompts survive a window change. |

The canvas lives in `planning.json` under `canvas.items`: notes, loose cuts, references and
storyboard rows placed anywhere. A row shows one board version with its cuts in order. Without a
saved canvas the board derives one `main` row on the current version and writes it only when the
user edits the canvas. Canvas edits are granular ops on `POST /api/item/planning` (kind `canvas`),
so two writers merge. A row advances when its version gets a checkpoint or an agent revision. New
multi-concept storyboards are placed as rows below the canvas. A production request names its
`row`, and its video stays attached to that row. Agents see the canvas, derived when never edited,
as a layout in `get_item` → `canvas`: every item's box in canvas units (x right, y down, x/y the
top-left corner, w/h), rows with their cuts' absolute boxes, and the bounds.

The line timing model shares the rhythm preview's temp voice pace: 6 characters per second for
lines containing Hangul, kana or Han ideographs, 14 otherwise, counting punctuation and collapsing
whitespace between words to one space. Counting spaces, 6 Korean characters per second is about
4.7 syllables per second, close to the articulation rate measured in spontaneous Seoul Korean
speech (4.5–4.8), and 14 Latin characters per second is about 170 words per minute.
At the voice's 1.65× limit, Korean reaches 9.9 characters per second, below Netflix's Korean
subtitle ceiling of 12. Lines that still won't fit get a timer on cut cards and in the large and
rhythm views. Agents see the natural reading time in seconds as `lineNeeds` on those canvas cuts.
The warning never blocks an edit or production.

The user can also change the canvas through the agent. A board selection of notes, references,
loose cuts and rows (the canvas layout owns the sizes the board and agents share) goes
on the request as `canvas: { selected }`. The server stores it with the planning revision the user
saw, and an empty selection means the whole canvas, as chat on the canvas page sends. Selected
cuts of the active row still go as a `storyboard` revision of those cuts, so a mixed selection
keeps both parts. Canvas requests never steer a running agent.

Every planning write stamps `rev` on the canvas items it adds, moves, resizes or rewrites, and on a
row the user switches to another version. A row advancing on its own to a newer version of its plan
keeps its `rev`. The agent answers with
`resolve_feedback.canvas: { ops }`: `add` (a note), `move`, `resize` and `write` (notes), `cut`
(a loose cut's text) and `remove` (notes, references and loose cuts, never rows).
The canvas change check validates the whole edit first: ids exist, ops other than `add` stay inside
a non-empty selection, kinds fit, and the canvas keeps at most 400 items. Ops on items whose `rev`
is newer than the request are skipped and reported, so a user who moves a selected item while the
agent works keeps their move. The canvas edit applies the rest in one write under the
planning lock, before any planning result, and returns `changed`, `added`, `removed` and
`skipped`. The canvas prompt sets the default scope: several selected
items mean arranging them without rewriting, removing or adding, one selected note or loose cut
means rewriting its text in place, and the request's own words win. An `add` whose trimmed text
matches a note already on the canvas, and not removed by the same edit, is skipped and reported,
so repeating a request converges. The change goes into `planning.json` `canvasChanges` (the last
10) with each touched item's prior state. Repeating the same ops for the request writes nothing and answers
`replay: true`; different ops are refused. `canvas-undo` on `POST /api/item/planning` restores
removed items at their original index, reverts changed ones and removes added notes, skipping
anything changed after the agent's change. A second undo changes nothing.

Each send from the board carries a `requestKey`. `POST /api/item/edit` with a key already on the
item, as a top-level request or a follow-up, returns that request and dispatches nothing. Sends
for one item are serialized, so two identical posts in flight still make one request.

A version the board makes records its `origin`: `duplicate` (줄 복제, a copy on a new row), `copy`
(a draft or edit kept as its own version), `edit` (a checkpoint of the user's edits) or `film` (a
row made from the video). Agent versions have none and are labelled by their stage. Planning
history labels board-made versions with their origin and parent ("v8 · 줄 복제 (v7에서)") and marks
the versions shown on a canvas row.

The board saves partial edits with `POST /api/item/planning`. Each draft names its base
version and the token the writer saw. Another writer changing that token causes a conflict.
The author can keep a separate version or reload. A document revision orders incoming saves.
The editor session keeps unacknowledged changes and unsent prompt text locally, keyed by
page and selection. The selection includes shot IDs, region, subjects, selected canvas items
and whether the prompt targets cut content or color frames. Switching tabs or widening the
selection moves the text. If the destination already has a draft, both drafts stay separate.
The editor removes the draft when the user clears the text or the server accepts the request.
A failed send keeps the draft.
Open requests and dismissed drafts survive leaving the item and reloading, subject to local
storage limits. Each item keeps up to 20 prompt drafts of at most 131,072 characters each.
A shot selection follows stable IDs across insertions. A draft follows the selected cuts
regardless of their order on the board. Removing a selected cut pauses the request until
the user chooses another cut. The text moves to that cut unless it already has its own draft.
In a pacing preview, marking a region pauses the shot in place. The prompt stays next to the
frame. Closing it leaves playback paused at that position.

An agent reads the request via `list_open_feedback` and its context via `get_item`. For a
canvas request, `list_open_feedback` adds the selected items as they are now, the ones gone, and
the ones changed since the request. Return one
result in `resolve_feedback.planning` using `ideas`, `outline`, `concepts` or `changes`. The same
decoder accepts older fenced replies. Each idea can describe a production approach and a
`basis`: what it takes from the workspace's material, with the source of each point. A
recommendation points to a 1-based choice and explains the tradeoff. It never selects
a card on the user's behalf. Results are keyed by request and alternative. An
identical retry is safe. A late proposal remains a separate version if the user has moved on.
Opening older items derives versions from feedback until the first planning write. A damaged
plan reports an error and leaves the video editor available.

Production checks the submitted material against the saved plan. A complete draft becomes a
version first. A production uses the supplied working material (`creative`) and only references
the user attached or named in this request or an earlier request it builds on. `get_item` lists
what's available, not what to use. The agent ignores other planning versions, ideas the user
didn't pick and canvas notes not selected for this request. It keeps files it makes outside
`references/`.
A production-provenance check reads the workspace files and verifies a
finished production against this: the plan, picked ideas, frozen copy,
attachments, kept script lines or adopted cuts only, and leaks. The new feedback contains the
chosen material, instructions and attachments, with a recovery copy in `history/planning/`. A
full film saved through `compose` can name that production `feedbackId`. Its media history then
points back to the exact request. For a one-to-one shot and scene, keep the shot ID as the scene
ID. The production plan can jump to its current frame range, including adjacent pieces after a
split, and the jump names the cut. A cut that plays in several parts offers one jump per part,
and a missing cut says so; neither guesses. After splits, speed changes and reorders the plan
and its cuts open from the production-time version (`creative.base`), never the current one.

A style frame is optional artwork on a numbered shot. A `storyboard.styleFrames` request
returns `planning.frames`. The studio validates the new item-local image layers, pins their
contents alongside composition assets, and versions the result without creating a film.
On production, `compose` with the request ID inserts omitted stacks and accepts motion on
the original layers for every piece of the shot, since all pieces share the shot's clip ID
after a split or retime. The response identifies resized artwork for review. The color preview
uses the same canvas dimensions, center coordinates and layer order as the timeline.

Once a video exists it is the truth, and its storyboard may drift. To explore again,
`POST /api/item/film-row` derives a throwaway board version from the live
film: one cut per scene in film order, the scene id as the cut id, the scene's seconds, the
production plan's text, and a `still`, a JPEG of the scene at a chosen frame pinned under
`history/compositions/assets/` with the scene id, composition revision, scene digest and time it
shows. Stills come from the published MP4 when it matches the live revision, else from encoding only
that frame's picture and scaling it to JPEG, without an audio mix. The version has `origin: "film"`,
and its row and any moves land in the same planning write. The revision is checked when the request
arrives and again just before that write, so a video saved or exported while stills are made
refuses the row; a retry with the same row id changes nothing. A storyboard revision that changes a
cut drops its `still`, and so does a new style frame. In an alternative, a cut whose `visual`,
`sketch` or `drawing` changed also drops its `frame`; a single revision keeps it.

The working row (`workingRow`) is the storyboard the current version stands on: the current version
when it is a storyboard, else its nearest storyboard ancestor. A single result for a request based
on the current version or on the working row becomes the current version, and the canvas rows that
showed its base move to it only when the result is a storyboard, so an ideas or outline answer
leaves the rows on their storyboards.

A storyboard revision may also return `alternatives`, two to four complete change sets for the
selected cuts. Each may carry a `title` (fallback "<source title> · n"). Each becomes a version on
its own row stacked below the source row, or below the temporary row when the source isn't on the
canvas; the source row keeps its version, and items pushed out of the
way keep their `rev`.

Applying picked cuts back is a production request with `creative.adopt: { shots, revision }`.
A cut stands for the film scene with the same id. It can't be placed
when no scene has that id (`missing`), or when its scene shares a clip with another scene the row
has no cut for, as with a row made before a split (`pieces`). `POST /api/item/adopt/preview`
reads the row as the board has it (`plan`, unsaved edits included, else the `base` version) and
reports the scenes the cuts replace, the cuts that can't be placed, cuts whose scene changed
since its still was taken, and whether the film has music or scene audio. The dialog offers the
cuts with checkboxes, all picked; picking another subset re-requests the preview after a short
pause, keeping the old preview while loading, and a reply for an older pick is dropped by the
store's sequence. Timing is compared on
the frame grid (`round(seconds × fps)` against the scene's frames), so an unchanged cut moves
nothing, and every later scene whose start changes is listed even when the total length stays
the same.

A row's changed cuts are those shots of its plan (draft included) that differ from the same-id shot
the film was made from, ignoring `still`, and whose id is a scene of the live film. The film's
baseline folds the production lineage (`productionLineage`, newest first) from oldest to newest: a
full production replaces every shot with its plan's shots, and an adopt production overrides only
its adopted cuts (`creative.adopt.shots`); a shot no production sets doesn't count. The production's
base row (`creative.base`) and rows made from the video offer none. The row action views the row,
previews those cuts with the row's plan, and opens the same dialog as the cut prompt, hosted inside
the canvas window so a detached canvas shows it there. Its estimate of how long applying takes is
the median of the item's finished production runs in whole minutes, at least 1, preferring runs with
`creative.adopt`. On finish, when the live film is the one that production made (the head of its
production lineage), the editor selects the first unbroken run of the adopted scenes in film order
(`adoptedSpan`) and loops it, once per request sent or running in the session. `adoptLanding`
decides each armed request against the item record and film: wait while it runs or waits for the
board's agent; otherwise land when the film is its production's, drop when it failed or stopped,
was superseded, undone (`decision`, restore versions, or a version it made that left the film's
lineage), or closed without its film, and wait only while an open request has no version in
history yet or its film hasn't arrived. Waiting while the
board is open or an edit is in progress. The apply in flight for a version
comes from the request record (`runningAdopt`, an `Option`: the newest `creative.kind: "produce"`
request with that `creative.base` and `creative.adopt` whose run is `running`, or has no run and
waits for the board's agent (`waiting` set) while open and undecided; a copy-paste request with
no run and no `waiting`, or any resolved or decided request, is not in flight), so it survives
reload and shows in every window; the UI refuses another apply for that version while it runs.
Opening the item arms every unfinished adopt request, and a request arriving later is armed even
if already done, so a second window lands it too.

Accepting the request, starting its run and saving its film each refuse a stale revision
("The video changed since you checked. Check the cuts again.") or a blocked cut; at save time
the live revision may also be one this request saved earlier. While it is open, patches,
commands and films without its `feedbackId` are refused. `saveProduction` requires the composed
film to keep the format, the scene id sequence, the music and every other scene exactly, so only
the adopted scenes change, in one composition write and one undo step. Artwork checks,
`resizedArtwork`, the style-frame gate and render-time detection look only at the adopted cuts
and match them by scene id.

With `localStorage["cutfac.timing"] = "1"` the board adds performance measures
`cutfac:planning:flush`, `cutfac:planning:intake` and `cutfac:planning:display` (per item and
planning revision) and `cutfac:canvas:edit`. A planning-timing analysis joins them with the
request's run times into intake, model wait and display per request; a long 36-cut color
storyboard in a workspace copy is the measurement fixture.

### Opening a video

For an [editable film](compositions.md), the board can play the composition before there is an
MP4. Each editor session belongs to a workspace, an item and its creation date. Desktop
settings store recent positions and unfinished requests in a separate local file per workspace.
The standalone board uses browser storage for its origin. Reopening a session leaves playback
paused and pending requests unsent. Only the active editor keeps its decoders. The board
draws incoming revisions on a canvas, using a bounded cache for recent frames.

The undo stack, marked frames and comparisons can all refer to a film revision. The item keeps
its saved documents and pinned sources in `history/compositions/`. MP4 export uses shared jobs
with independent video segments and a continuous soundtrack. Only an explicit export or render request
builds the full MP4. A download pins the requested revision and keeps the verified file
by digest so a later edit cannot change the copy being saved. The latest published film and
the review ranges for the last edit or request live separately under `history/compositions/`.
Rolling a request back (이전으로 되돌리기), including with pending versions, clears the review
ranges, since it returns to a film the user has already seen.

The editor starts the playable file through `/files/` with HTTP byte ranges. A separate
`/api/item/preview` request supplies the poster, 16 timeline frames, dimensions, duration and
frame rate when available. Playback can start while that request is still in flight.
The editor checks the workspace-relative path, size and modification time. A missing or
unreadable cache falls back to the video. Once the first frame loads, the editor can sample
the timeline and probe the frame rate in parallel, then save the complete preview atomically.
The server checks the source version again before writing. Each new version replaces the
previous cache for that path. Removing the preview directory leaves the original files intact.

During a drag, `POST /api/item/composition/scrub` supplies JPEG sheets for the current window
of source footage and the direction of travel. The server checks the source identity before
and after extraction. For supported AVC clips a worker reads MP4 packets and transfers the
selected WebCodecs frame to the board. The native player handles playback, slow seeks and
unsupported sources. Approximate frames stay in the preview. Edit attachments and exports
always use a verified master or the selected revision's source files.

After a successful render with a named video output, the render process gives the editor a
chance to save its frames first. It fills a missing preview with ffmpeg in the background
while the process remains open. A failed preview never changes the render result.

The editor shares one SSE connection at `/api/events?id=<item>`. Named events carry workspace
changes, new film revisions, the current render and the agent's replay and live output.
A single watcher per workspace survives navigation. The server batches changed paths for up
to 300 ms so writes to one video leave the others' ready views intact. Reconnects and
workspace-wide changes trigger a full refresh. A change to the active composition
also starts a short burst of metadata checks for saves between filesystem notifications.
Other pages can listen for workspace changes at `/api/events`. The separate item run and render routes remain available.

In the pre-port Electron desktop shell (`electron/` at `680c47787e`), the editor reads the item, its saved preview and the video's byte ranges through
`cutfac-playback://`. A separate Electron session sends those reads to the same workspace server
so they can start even when all the board's HTTP/1.1 connections are busy. The handler checks
the initiating board origin and a new ID for each server lifetime. It returns the original
streaming response so a seek or a change of video can cancel the previous read. The workspace
server still checks every file path. Browsers use the regular HTTP routes.

### Editing by chat

Users do not edit video themselves. The item editor only says where and what; agents do the editing
with ffmpeg and the skill.

1. **Target.** The user selects a range on the timeline and, optionally, a box on the frame. Both
   are stored on the feedback entry in `item.yaml` (`timecode`, `end`, `region`).
   A request sent from a cut in the editor's storyboard strip also names that cut (`shot`): every
   cut in a multi-cut range (`rest`), or one piece of a cut that other footage splits (`piece`). The
   prompt adds each cut's intent, line, visual, style frame layers and last style check, and where
   the other pieces of a split cut now play.
2. **Context.** Before the agent starts, the core saves `before.*` (a copy of the media), `clip.mp4`
   (the range, re-encoded frame-accurately), and `frame.png` (the frame with the box drawn) under
   the item's `edits/<feedback id>/`. The prompt names these files, the timecodes, and the original,
   and lists the item's `sources`: folders, files, and http(s) links the user wants read, stored
   relative when inside the workspace and absolute outside it. Nothing is
   read when they are saved; the agent says when one is gone.
3. **Run.** The agent runner runs `claude -p`, `codex app-server`, `opencode acp` or
   `agy acp` in the workspace and streams steps over the editor's SSE connection. Claude Code,
   OpenCode and Antigravity resume the item's session. A lost OpenCode or Antigravity session
   starts fresh with bounded history from that agent only. OpenCode and Antigravity share ACP v1
   over stdio: a stored session resumes or loads as advertised,
   load replay is suppressed, and only Cutfac's MCP server is passed in ACP. ACP requests may
   choose advertised model, effort and mode; an unavailable choice fails. Permission requests
   and form questions go to the board; credential fields cancel their form, and always-allow is
   never offered for unnamed tools or feedback. Stop sends `session/cancel` and cancels pending
   requests; no ACP terminal or filesystem RPC is granted. Images are the marked frame and user
   attachments inside the workspace, dropped if missing or outside, inline within the 10 MiB
   per-file and 30 MiB per-prompt budget when advertised, else resource links. Follow-ups to a
   running ACP agent queue for the next turn; OpenCode and Antigravity don't steer or correct
   dictation. OpenCode uses a dedicated config directory and disables project configuration.
   Subsequent edits wait in the item's queue.
   Codex uses the user's usual settings and memories. Each run starts an ephemeral thread so it
   stays out of the Codex sidebar. The prompt carries recent Codex requests, follow-ups and
   replies from the item's feedback. Older Codex thread IDs are ignored. The command
   lines are built for each agent. Claude's stream-json output is read;
   Codex is spoken to over the app-server's stdio JSON-RPC: `initialize`, `thread/start`, then
   `turn/start`, until `turn/completed`. The run registry keeps one run per item. A request may name the model and
   effort (`claude --model --effort`; the thread's `model` and the turn's `effort` for Codex); left
   out, each CLI uses its own default. The agents ask the board, as they would ask in a terminal,
   before they use a tool the user's settings don't allow: Claude through its
   permission prompt, Codex through the app-server's approval requests.
   Always allow keeps the rule the agent offers, and the workspace stays trusted for it. Codex works in its own sandbox and searches the web when
   the item has source links. Without an agent the request stays queued; the chat offers
   "Copy prompt" so any agent can pick it up.
4. **Line.** One run works on an item at a time. A request sent while the item's agent is busy, or
   while earlier requests wait, is stored with `waiting: <agent>` and runs in the order requests
   were made. Its context and `baseline` are taken when its turn begins, so its before side is the
   result of the run ahead of it. A run that finishes hands the item to the next waiting request; a
   failed or stopped run pauses the line until the user continues it or cancels the rest
   (`/api/item/edit/continue`, `/api/item/edit/cancel`). Waiting requests can be reworded
   (`/api/item/edit/reword`). The user's own agent sees `waiting` in `list_open_feedback` and leaves
   those requests to the board.
5. **Result.** When the run ends, the media as it is now is kept as `after`. The user compares
   before and after, then approves (the edit stays) or restores (`before` is copied back), or asks
   again with the same target.
6. **History.** Each item keeps `history/history.yaml`: an undo stack of media and field changes,
   the saved versions of each media file (the `before` and `after` copies, or copies under
   `history/`), and the version each file should hold. A file that no longer matches it was changed
   outside a request and becomes an entry of its own before the next undo. Undo and redo copy a
   saved version back and update the request's verdict; they wait until no agent is on the item.

### Reviewing renders

Agents judge a render by looking at it, not at the code that made it. Before rendering, the skill
has the agent write the item's `brief.md` and `shotlist.md` and get the user's okay. After
`verify_item`, `review_media` writes `review/<video>/` in the item: frames from the first to the
last, a contact sheet of them, and a six-frame strip across each detected cut, where half-finished
motion shows. The agent names the three largest defects, fixes only those, renders, and reviews
again, so each round is a small, local change. The core only renders frames; judging them is the
agent's job.

A production with style frames gets one more check before it is resolved. `check_style_frames`
compares each framed shot with the live film at a representative frame: the user's choice on the
board, else the agent's, else the frame where the layers come closest to the plan (the middle of
the first run of equally close frames, so a still shot never picks its last frame). Frames count
from the start of the shot as planned, so a split, a speed change or a move keeps the same moment.
An approved layer is every visible layer with its id or `originId`, or, when none is visible, the
layer drawn with its approved artwork. The check reports approved layers that are missing, hidden,
replaced by other artwork, moved or resized, and marks a shot as changed when it no longer plays as
one continuous part. It also scans every frame of the shot for layers that shared a box in the
style frame and stay apart for at least 0.1 s: size always counts, position only when both layers
move or neither does, and full-canvas layers never pair. An automatically chosen frame moves to the
first such break. It writes `review/style-frames/<request>/check.json` and, when the MP4 matches
the live revision, a pair image per shot with the style frame on the left and the video frame on
the right. `resolve_feedback` refuses the request until a `check_style_frames` check describes the
live film; a frame picked on the board doesn't count, and a run that ends without resolving leaves
the request open. Fixing what the check finds stays the agent's job. The production prompt has the
agent render and then rely on this check rather than compare layer values by hand beforehand, since
a pair that drifts apart mid-motion is easy to miss in the values. The editor reads the same file to
show the representative frame beside the style frame.

Each review also writes `review.yaml` (the video, when, which frames and strips, and what could not
be made). The item's Checks tab reads it to show the user what the agent last judged each video by,
and says so when the video changed after the review. The same tab shows whether the item's template
is ready and the checklist renders are held to.

### Templates

A template (a format in the core) is a folder with a `format.yaml` that declares what making an item
with it takes: Agent Skills, programs on `PATH`, and inputs chosen per item. The
spec is in [templates.md](templates.md).

Cutfac has no importers. The user's agent reads a link and writes the folder; the core only
decodes it and reports what is missing (`check_format`, `/api/formats/status`), so any source that
an agent can read works without code here. Installing skills or programs is the agent's job, with
the user's consent; the core never downloads or installs anything. Edit requests point the agent at
the template's README, skills and the files of the item's chosen inputs.

The board can run that agent for the user. An
import is a conversation stored in `.cutfac/imports/<id>.yaml`. Antigravity can't run template or
onboarding learn imports. Claude Code, Codex or OpenCode can be selected automatically for
imports; only when Antigravity is the default does the user pick a supported provider explicitly,
with onboarding sources unread until then. Claude and OpenCode resume a session when
available. Fresh sessions and Codex replay the conversation. Consent is enforced by what the CLI
may run, not by asking the agent. Until the user presses Allow, Claude Code gets read tools only and
Codex its read-only sandbox, and the workspace's MCP write tools are off. After Allow, Claude Code
may also edit the workspace and run commands that fetch and move files, inside its sandbox and
without credentials in their environment, and Codex gets its workspace-write sandbox with network
access. In both phases Claude Code is kept from reading outside the workspace, credentials and
`.env` files. Codex has no such limit: its sandboxes restrict writes and,
after Allow, nothing stops its shell from running what it fetched. OpenCode denies shell and external directory
access throughout import. Allow enables workspace edits and `save_format`. Imports that require
shell commands need another agent. Imports load only the workspace's MCP server. When a run after Allow ends, the skill sync copies each new skill to the
skill folder it is missing from and records the skills and formats the import added
since Allow.

### Where the UI runs

All options share one local process (API + MCP), because agents, ffmpeg, yt-dlp, and renderers
need the machine. Only the origin that serves the SPA differs:

- **Pre-port: localhost.** `cutfac serve` served the SPA and API on `localhost:4317`.
- **Later: hosted UI + local daemon.** The same SPA served from a public origin talks to the local
  daemon (`?api=http://localhost:4317`). This needs CORS for that origin, a pairing token, and
  validation of Chrome's local network access prompt and Safari's localhost policy.
- **Desktop shell.** The pre-port `electron/` shell wraps the same server and SPA. The server
  runs as a sidecar bound to `127.0.0.1` and serving the bundled web directory, and the window
  loads it. The packaged app updates itself with electron-updater from cutfac.com, which
  redirects to short-lived links into the private bucket where release artifacts are published
  (`latest-mac.yml` plus the signed zip). The free version and paid plans get the same updates,
  so the app sends no license key with them.

A pure in-browser version (File System Access API, ffmpeg.wasm) is out of scope: agents cannot
reach a browser tab, which breaks bring-your-own-agent.

### Open source and paid add-ons

The core stays fully usable offline and for free. Paid features are services that need a server,
so they cannot be bypassed and do not lock local data:

- Managed publishing and metrics collection using our platform API approvals (TikTok Content
  Posting API audit, Meta app review), with quotas as the free tier.
- Phone review links through a relay.
- Cloud render bursts, backup and sync, and team reviewers.

Mechanics: `cutfac login` (device-code flow) stores a token locally; the daemon attaches it only
to cloud calls; entitlements are always checked server-side; the SPA reads entitlements from the
daemon to show upgrade prompts. Use a merchant of record (Polar or Lemon Squeezy) for billing.
For hosted execution, use per-job isolated runners (for example Firecracker microVMs) with the
agent staying on the user's machine and connecting through remote MCP.

### Licensing notes

- The core is under AGPL-3.0 (`LICENSE`). Planned: skills and
  templates under MIT, with their own LICENSE files once this is confirmed.
- Remotion needs a company license for some commercial uses and hosted rendering. Keep it an
  optional starter template, not a core dependency.
