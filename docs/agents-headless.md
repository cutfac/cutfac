# Headless agents

This contract lets a person's own agent in any folder use Cutfac MCP tools directly. The desktop
board reflects file changes live through the existing watcher and refresh path. Editing stays
direct: no delegation tool, in-app agent run, or required changes to agent permissions.

## Phases

- **Phase 1 — Connection:** user-scope registration, refresh/off, onboarding, notice, Settings,
  CLI, workspace binding and rechecks, protocol v1, `get_app_state`, and `show`. Item navigation
  stays in the background by default; empty `show` foregrounds the app.
- **Phase 2 — Editing tools:** app selection/playhead reads, variant pick/merge/restore, planning
  tools, undo/redo, and local-path media import.
- **Phase 3 — Access control & Richer presence:** global external access, client approvals and
  live activity for direct MCP editing.
- **Phase 4 — Final Headless Polish:** workspace discovery and switching, board pointers,
  external-agent handoff, and an opt-in Claude Code tool auto-allow preset.

## User-scope connections

Each supported agent gets one user-scope entry written by its adapter in that agent's native format:

- Name is `cutfac` for packaged builds and `cutfac-dev` for source builds; `CUTFAC_MANAGED`
  matches that value. The two ownerships use separate app data, sockets, and entries and never edit
  each other.
- Command is an absolute executable; source builds insert absolute source arguments first.
  Arguments are optional source arguments then `mcp --agent <name>`. There is no workspace value,
  `--workspace`, or `--run`, so one registered agent works in any folder.

An entry is owned only when its key and `CUTFAC_MANAGED` match the ownership, its command is
absolute, and its arguments are the optional source arguments followed by `mcp --agent <name>`
with no workspace, run, or launch override. A stale entry with an otherwise valid owned shape
(such as an old executable path) may be corrected; a malformed or differently shaped entry is not
owned.

The config engine edits only known adapters' user-scope entries. It preserves unrelated entries,
comments, key order, newline style, and file mode, and replaces files atomically; if a
format-preserving edit is impossible it fails without writing. A malformed config, unowned key,
or malformed marked entry is a collision: make no change, add no alternate key, and report the
file and fix. Removal applies only to an entry verified as owned at removal time. Connect, refresh,
and onboarding never touch agent permission files, allow rules, approval or sandbox settings,
or trust markers. Project- and local-scope registrations stay untouched; board-launched runs keep
their own `--run` ownership and consent rules.

Agent configs and their parent directories may be symbolic links, including a dotfiles checkout
outside the home directory. Optional Claude settings are included. Existing targets must be
current-user-owned regular UTF-8 files up to 4 MiB with a single hard link. Dangling or cyclic
links are refused; a missing ordinary file in a linked existing directory may be created. Cutfac
refuses the edit if a link is retargeted or the original file changes before publication. Otherwise
it replaces the resolved file atomically, preserving its mode and the link. Codex aliases share a
lock keyed to the physical directory. Cutfac preferences and connection locks still reject links.

Explicit-off choices, onboarding results, and notice dismissal live in per-ownership app data
shared by CLI and app, with connection mutations serialized across processes. Explicit off always
overrides refresh. Turning off records off first, then removes a verified owned entry; failed
removal still leaves off recorded. Turning on registers first and clears off only after verified
success. Automatic refresh covers detected agents and skips undetected agents, explicit-off
agents, and collisions.

Onboarding before the first workspace prechecks detected agents and lets the person choose; one
confirmation connects selected detected agents, records off for detected agents left unselected,
and shows per-agent results. Skipping or deferring makes no explicit choice and creates no
indefinite gate. Existing workspaces refresh each launch; later launches also refresh detected
agents unless explicitly off. Connection detection is passive and never executes an agent process.
The first launch of this feature for an existing workspace shows one dismissible notice, with
dismissal remembered. Settings > AI agents shows status and live toggles that apply immediately
and report failures inline; a running agent still needs its own restart. Onboarding and Settings
both offer a copy prompt with the exact connect command, restart, verification that Cutfac is
listed, and calls to `get_skill` and `workspace_overview` first and then `get_app_state`.

### Optional Claude Code tool auto-allow

Settings → AI agents offers a separate, explicit action that never runs automatically. It inspects
and edits only `<claudeConfigDir>/settings.json`. Before applying, it previews the exact file path
and the single `permissions.allow` rule: `mcp__cutfac` for packaged builds or `mcp__cutfac-dev`
for source builds. The edit preserves formatting and unrelated settings. A collision stops the
edit without writing.

## CLI

`cutfac connect [--agent <name>|all] [--off] [--json]` keeps this published interface and needs no
workspace, running app, or project config edits; a source checkout runs it as `cutfac-dev`. No
`--agent` targets detected agents; `--agent <name>` targets one known adapter; `--agent all`
targets every supported adapter. Without `--off`, detected targets are connected or refreshed and
undetected targets are skipped. `--off` records off for each target and removes a verified owned
entry. Human output is per agent with actual outcome and restart steps; `--json` emits one
document with one result per agent carrying its actual status. Exit status is nonzero when a
requested change fails, conflicts, or names an unknown agent.

## External access control

Settings → AI agents controls the desktop socket separately from each agent's registration.
`externalAccessEnabled` lives in `<AppData>/external-access.json` per ownership and defaults to
`true` for backward compatibility. Off closes the listener, disconnects active clients, cancels
pending prompts and clears presence. On starts listening again. Connecting an agent from
Onboarding or Settings also turns access back on.

The desktop normalizes known agent IDs (`claude`, `codex`, `opencode`, `antigravity`) and common
aliases from the v1 identity fields below. Agents connected through Onboarding, Settings or
`cutfac connect` are pre-approved without a prompt. For an unapproved client, concurrent requests
share one board prompt per client identifier. The window or Dock calls for attention if the board
is unfocused. **Allow** saves approval for that identifier. **Don't allow** or a 45-second timeout
denies the request with an actionable `approval_required` error. Settings → AI agents lists approved
external clients; **Revoke** immediately disconnects that client's active sockets.

**Security boundary:** `agent`, `client` and `clientInfo` are self-reported over a local Unix
socket, not authenticated process identities. The global switch controls whether the socket exists;
the `0700` directory and `0600` per-user socket enforce OS-level access. Approval gives people
visibility and consent for unfamiliar local tools. It neither grants agent permissions nor
bypasses workspace root guards. The switch controls desktop access, not independent file access.

## Workspace binding, MCP tools, and live files

At stdio startup, resolve the workspace: valid explicit `--workspace`, else cwd or
nearest ancestor workspace, else the desktop's active workspace from the control socket. An
invalid explicit value fails without fallback. If the socket is unavailable, a packaged macOS
server runs `open -g -b com.cutfac.app --args --background-launch` and retries for a bounded time.
The board loads but stays hidden until the user clicks the Dock icon, launches Cutfac normally,
or explicitly requests that an agent bring it to the front.
Source builds never launch the app and instead print the actionable start command
(`bun run desktop:dev` here). A reachable app with no workspace, or no workspace after retry,
fails without creating anything. Non-macOS packaged builds are manual.

File tools use the existing `Workspace` guard on the bound root, need no app, HTTP, or socket,
and keep existing consent checks. A file change made through MCP is picked up by the desktop's
existing watcher and SSE refresh when that workspace is open; there is no file-change socket
message or HTTP write.

- **Desktop-derived sessions** (bound from app state) recheck the desktop on every tool call. If
  the app is unavailable, file tools stay available on the bound root and app-only tools report
  unavailable. An observed mismatch blocks workspace reads and writes until the roots match again
  or an explicit switch succeeds. Never silently retarget.
- **Explicit `--workspace` and cwd sessions** stay pinned regardless of desktop state. File tools
  are unaffected by switches or unavailability. `get_app_state` and `show` require a
  reachable desktop whose active root matches the pin.
- **`list_workspaces`** (read-only) lists known desktop workspaces and marks the active one.
- **`switch_workspace({ root })`** (write) switches the desktop to an existing workspace and waits
  for its board to be ready, even when that workspace is already open. A desktop-derived session
  clears any mismatch and switches all tools together, including `compose`, `render` and
  `check_style_frames`. Changing roots stops the session's old renders, forgets previous compose
  revisions, refreshes the new workspace's skill copies and reconnects presence. Pinned sessions
  refuse rebinding.
- **`get_app_state`** takes no arguments and returns the matching state directly:
  `{ workspace: { root, name }, tabs: string[], focusedItem: string | null, playhead?: number | null, selection?: ControlSelection | null }`.
  The playhead and selection describe only the focused item (see protocol below). On failure it
  errors, naming bound and active workspaces on mismatch and telling the caller to switch back or
  reconnect.
- **`show({ id?, time?, focus? })`** selects an item in the background unless `focus: true`.
  The optional `time` is finite, non-negative seconds and requires `id`. Without `id`, `show({})`
  brings Cutfac to the front and `show({ focus: false })` returns state without changing the
  window. Only foreground Cutfac when the user explicitly asks to see it. The tool uses the
  bound root, acts only when the desktop active root matches, changes no files, and succeeds
  when delivery to the app is acknowledged, not when video decoding or playback is guaranteed.
- Tool instructions, skill, and copy prompt call `get_skill` and `workspace_overview` first.

### Board handoff

The board's external-agent action saves the pointed request without starting an in-app agent run.
It copies a short prompt with the item ID and feedback ID, directing the external agent to
`get_app_state` for live context and `list_open_feedback` for the saved request.

## Phase 2 editing tools

These file tools work without the desktop. Each write accepts optional `ifMatch`. If supplied,
`owner` is required (`get_item.doc.created` or `""` if absent); add the relevant tokens below
from `get_item.revisions` or `get_planning`. Only the named parts are checked. On a busy lock or
conflict, reread and reconcile rather than dropping checks or overwriting another edit. Every write
checks a board-issued `--run` token if present. If that run has ended, stop rather than retrying.
Read-only tools do not require a live run.

### Variant decisions

Use `item` (item ID), `feedbackId` and, except for restore, `variantId` from `variants.saved`.
The three writes take the film lock, check `ifMatch` for `item` and `film`, and recheck run
ownership there. An open waiting request or a live board-owned run on that request blocks other
writers. Each write returns `{ id, feedbackId, revisions: { item, film, history } }` plus:

- `pick_variant`: keeps the whole take. Send `file` and its `revision` if present to check the
  seen take (`revision` requires `file`). Returns `variantId` and optional `picked`.
- `restore_edit`: rolls back to the pre-request video, keeping saved versions available.
  Returns `decision: "restored"`.
- `merge_variant`: applies a ready preview. Repeat its inputs plus the preview's top-level
  `revision`. It recomputes the preview and refuses stale revisions or unknown choices.
  Returns `variantId`, `taken` and optional `revision`.

First call read-only `preview_variant_merge` for a partial pick. Optional `range: { from, until }`
uses global integer frames `[from, until)` inside the film, not desktop seconds. Without it the
preview uses the request selection or the whole film if unscoped. Set `split` to cut eligible
edges and `choices` to a map of preview item IDs to `"mine"` (current) or `"theirs"` (take).
Preview again with those choices. The result is either `{ status: "unavailable", reason, message }`
or `{ status: "ready", revision, base, baseFrom, range, rangeFrom, items, taken, outside, changes, cuts, film }`.
An unknown request or take is a tool error.

### Planning and storyboards

All three tools return `{ id, owner, planning, revision }`. The book includes `versions`, `drafts`,
optional `current` and the canvas. Pass `ifMatch: { owner, planning: revision }` using the
**top-level** token, not the book's numeric revision. Writes recheck the run before commit.

- `get_planning({ id })` reads the book, deriving it from feedback if no planning file exists.
- `update_planning({ id, change, ifMatch? })` applies one change under the planning lock.
  For `kind: "draft" | "checkpoint" | "discard"`, pass `base` (version ID) and `expected` (that
  draft's token or `null` if absent); `draft` also needs `value`. For `select`, pass `base` and
  the current version ID or `null` as `expected`. For `fork`, pass `base`, `value` and optionally
  `row: { id, x, y }` to place a storyboard copy. `canvas` takes `ops`; `canvas-undo` takes
  `feedback` (request ID).
- `create_film_row({ id, production, revision, row, title, why, shots, moves?, ifMatch? })`
  uses a `produce` feedback ID and `get_item.revisions.film` as `revision`. Pass a new
  `row: { id, x, y }`, optional moves of the same shape, and one shot per scene in film order
  (1–256): `{ scene, frame, sketch, visual, line, purpose, drawing?, figures?, artworkFrom? }`.
  Each `frame` is an absolute integer frame in that scene. After staging stills it rechecks
  the film and supplied `film` and `planning` tokens under film and planning locks.

### History and local files

- `undo_item` and `redo_item` take `{ id, entry?, ifMatch? }`. They step back or forward one
  history entry under film and history locks, checking `history` and `film` tokens. Optional
  `entry` pins the expected entry ID. An empty direction, wrong entry or any live board-owned
  run on the item (even the caller's) blocks the step. Returns
  `{ id, cursor, entries, canUndo, canRedo, revisions: { item, history, film } }`, with `entries`
  a count.
- `import_local_media({ id, source, target?, name?, ifMatch? })` copies a readable local regular
  file from an absolute path (up to 8 GiB). No symlink source, directory or special file.
  `target: "media"` (default) accepts a single video/image filename by extension; `"references"`
  accepts a relative path including subfolders. `name` defaults to the source basename. No
  absolute destinations, NUL, backslashes, empty, hidden, `.` or `..` components. Names are
  normalized and collisions renamed, not overwritten. Imports check owner only and publish through
  the guarded workspace under the item or references lock. Returns
  `{ id, target, path, revisions: { item } }`; use the returned item-relative media filename
  or top-level `references/` entry, not the proposed name.

## Desktop control protocol v1

The desktop main process hosts `<userData>/control/mcp.sock` for its ownership. The `control`
directory is mode `0700` and the socket mode `0600`. The same-user boundary rests on filesystem
ownership, mode, and path checks: the host checks the exact path, refuses symlinks, wrong
ownership, or wrong modes, and does not unlink a live socket. Any process running as the same OS
user can connect while enabled. There is no process authentication, no peer-credential call, no
TCP or HTTP form, and no arbitrary command, shell, filesystem, URL, or navigation operation.
`show` and `presence` require the active root; `id` is validated in that workspace.

Frames are UTF-8 JSON, one object per `\n`-terminated line, bounded at exactly 64 KiB per line,
decoded by strict closed v1 Schema. Unknown versions, operations, and fields are rejected;
buffers, connections, and idle time are bounded. An oversized or unterminated line closes the
connection. A bounded malformed frame receives `ok:false` when a reply is safe, without changing
state. Accepted requests are:

```json
{"v":1,"op":"state"}
{"v":1,"op":"list_workspaces"}
{"v":1,"op":"switch_workspace","root":"/abs/workspace"}
{"v":1,"op":"show","root":"/abs/workspace","id":"item-id","time":12.5,"agent":"codex","client":{"name":"codex"}}
{"v":1,"op":"presence","root":"/abs/workspace","agent":"codex","clientInfo":{"name":"codex","version":"1.0.0"},"working":true,"activity":"Importing media","itemId":"item-id"}
{"v":1,"op":"presence","root":"/abs/workspace","agent":"codex","clientInfo":{"name":"codex","version":"1.0.0"},"working":false}
```

All operations except `presence` accept optional `agent: string` and
`client: { name: string, version?: string }` metadata. `presence` uses `agent` and `clientInfo`
for the same approval check. For `show`, `id`, `time` and `focus` are optional and omitted when absent;
`time` requires `id`. Example responses:

```json
{"v":1,"ok":true,"state":{"workspace":{"root":"/abs/workspace","name":"Workspace name"},"tabs":["item-2","item-1"],"focusedItem":"item-2"}}
{"v":1,"ok":false,"message":"explanation"}
```

- Once approved, `state` returns the active workspace snapshot; `tabs` holds deduplicated
  item IDs in most-recently-used order, `focusedItem` an item ID or `null`. No active workspace
  returns `ok:false`.
- `list_workspaces` returns `{ v: 1, ok: true, workspaces: [{ root, name, active }], state? }`.
  `switch_workspace` requires `root`, clears old-root presence on switch and returns
  `{ v: 1, ok: true, state }`. Both go through `ControlAccess.authorize`. Existing-workspace
  validation requires `cutfac.yaml`, rejects symlinks and root escapes, and never writes files
  or creates a workspace.
- `ControlState` evolves additively within v1. Older snapshots may omit `playhead` and
  `selection`; each may also be `null`. Non-null values require non-null `focusedItem`.
  `playhead` is finite, non-negative seconds. `ControlSelection` is
  `{ range?: { from, until }, cuts?: string[], items?: string[], pointers?: Pointer[] }`
  with at least one field. Range endpoints are finite seconds with `0 <= from <= until`.
  Each supplied cut or canvas item list contains 1–256 unique printable, nonblank IDs of at most
  256 characters.
  In both `ControlState` and `get_app_state`, `selection.pointers` is a bounded array of validated
  `{ time, end?, region?: { x, y, w, h }, media? }` snapshots from the focused item's active
  target region or range and staged pointers.
  Requests and responses remain closed, including nested selection fields
  (`onExcessProperty: "error"`); older strict readers need updating to accept new fields.
- `show` accepts only the active workspace root. With `id` it selects the item; with
  `time` (seconds) it also seeks. The boolean `focus` defaults to false with `id` and true
  without it. Only true restores and foregrounds the window. The request is acknowledged after
  delivery to the board, not after media decode. A wrong root, invalid ID, or time without `id`
  is refused with no UI change.
- The board reports tabs, focus, playhead and selection and receives validated `show` and presence events
  only through trusted preload. The renderer has no socket or raw IPC; main validates sender
  frames and payloads.

### Richer presence

`presence` requires the active `root`, `agent`, `clientInfo` and `working`. The desktop acknowledges
it with the current state and keeps the connection open for updates. With `working: true`, v1 also
accepts optional `activity?: string` (printable, nonblank, at most 120 characters) and
`itemId?: string` (a validated relative item ID). With `working: false`, both fields must be
omitted. The Schema stays closed (`onExcessProperty: "error"`).

External MCP calls send `working: true` with a short activity label derived from the tool and an
`itemId` when targeting an item. `Effect.ensuring` sends `working: false` without either field on
success or failure. The board shows the active agent's name and current activity. Disconnecting,
switching workspaces, revoking approval or turning external access off clears presence.

## Module responsibilities

- **`src/core`:** agent adapters, normalized entries, ownership, format-preserving edit planning,
  off/onboarding/notice state, client ID normalization, external access settings and approvals,
  locking, results, and transport-free protocol schemas. It uses
  injected home, app-data, filesystem, clock, and launch details and has no Electron, MCP, HTTP,
  socket, or UI code. Connection management touches only fixed user-scope config paths and app
  data under those injected roots; a linked config's target may resolve outside them. Local import
  reads a caller-specified source but always writes through `Workspace`.
- **CLI:** parses `connect` flags, calls the core engine, prints human or JSON results, and sets
  exit status; it contains no config-format or ownership logic.
- **Electron main, Bun sidecar, preload:** app lifecycle, userData, passive detection,
  onboarding/notice, IPC, and trusted preload. Electron calls the same core engine through a
  dedicated Bun sidecar; CLI and Electron share one app-data resolver. Main hosts the socket, app
  state, root matching, approval prompt lifecycle, client disconnection and event routing.
- **`web/` board:** onboarding, notice, Settings toggles and revocation, approval and copy prompts,
  tab/focus reporting, `show` delivery, and live activity through preload. Workspace content
  refreshes only through existing server events.
- **`src/mcp` stdio server:** manages workspace binding, serves file tools through `Workspace`,
  calls the desktop client for state, discovery, switching and `show`, and enforces per-call
  rechecks. It sends client metadata and brackets tool calls with presence updates. It writes
  no configs or off state.
- **`src/server` and skill:** keep watcher, SSE, consent, and run ownership unchanged and expose no
  socket route. Skill and tool text put `get_skill` and `workspace_overview` first.

## Acceptance

Acceptance tests use isolated temporary homes, app-data roots, userData profiles, and disposable
workspaces, with injected filesystem, clock, detection, and launcher fakes. They never read or
write real configs, app data, or workspaces, and reach no external network.

- **Registration:** detected agents gain one owned entry in the required shape, repeated connects
  are no-ops, packaged and source never cross-edit, collisions leave bytes untouched, and unrelated
  entries, formatting, and project/local configs stay byte-identical. Off is shared and overrides
  every refresh; permission files and allow rules stay unchanged; detection starts no agent
  process. Onboarding confirms a selection in one action, existing and later launches refresh
  unless off, the notice appears once and stays dismissed, Settings toggles apply live, the copy
  prompt contains connect, restart, the listing check, `get_skill`/`workspace_overview` first, and
  `get_app_state`, and CLI defaults to detected agents, takes a name or `all`, records off, and
  reports one result per agent with actual status.
- **Binding and tools:** resolution order and the invalid-explicit failure, bounded launch retry,
  per-tool rechecks for desktop-derived sessions (blocking file and app calls while roots differ
  and resuming when they match), pinned explicit and cwd sessions, unavailable-desktop behavior,
  flat `get_app_state`, `show` focus/seek/foreground/delivery rules, and live file refresh through
  `Workspace` all hold.
- **Protocol:** owner/mode/path checks (`0700` directory, `0600` socket, no peer-credential call
  or TCP), exact frames, 64 KiB and framing limits, strict Schema, MRU `state`, `show` refusal
  rules, preload-only board bridge, `--run` scope, consent rules, and unchanged dependencies all hold.
- **Editing:** v1 accepts old state and focused playhead/selection, rejecting unfocused values,
  invalid ranges, duplicate IDs and excess fields. Stdio lists all ten editing tools. Picks,
  partial merges and restores honor request ownership and preview checks; planning drafts,
  checkpoints, row forks and film rows persist with revision checks. Busy locks, stale tokens
  and ended runs block conflicting writes. History steps restore and reapply edits, refusing
  empty steps and live runs. Imports copy real media and references without overwriting or
  escaping the destination and reject symlinks, special files and unsafe names.
- **Access:** default-on and saved settings are isolated per ownership. Off closes the socket and
  cancels prompts; On and connecting from the board restore listening. Connected agents and their
  aliases skip prompts. Concurrent requests from one unknown client share a prompt. Denial and timeout report
  `approval_required`, approval persists and revocation disconnects the affected client.
- **Presence:** v1 accepts older frames and rejects invalid activity, unsafe item IDs, extra fields
  and idle activity or item IDs. Tool success and failure clear activity. Disconnect, workspace
  switch, revoke and global Off clear board presence.

## Open decisions

- Multi-window `show` routing and how tabs and focus from several windows aggregate.
- Out-of-range `show` times (refuse or clamp) and whether seeking pauses playback.
- How a client resolves identical user-scope and project-scope names in one session.
- Connection and idle limits beyond the documented frame, field and approval bounds.
