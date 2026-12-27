# Editable films

A Cutfac item can hold a `composition.json` next to its MP4. The editor plays the composition
as soon as an agent saves it. Scrub, step with the arrows, drag a range to loop it, or draw
a box and ask for an edit. The playhead and play/pause state survive a valid revision. During
a broken save the editor keeps the last good frame and shows the problem.

## Edit on the board

1. Drag a range or use **I** and **O** at the playhead. The magnifier expands the selected
   range or a few seconds around the playhead and loads thumbnails for that interval.
   Click the playback clock to enter exact times in seconds or minutes and seconds. Leave
   the end empty to mark a single point. Use the arrows to step one frame at a time.
   The timeline snaps to nearby cuts and caption edges. Hold Alt or Option to skip snapping.
2. Use **Split** at the playhead, or select a range to replace the footage, change speed or
   volume, keep just the selection, or delete it. Choose a replacement video and its start time.
   By default the existing sound and layers stay in place. Double-click an image or shape,
   or choose it in **Layers**. Drag it to move it and use the corner handle to resize it.
   The arrow keys move the focused handle by one pixel, or ten with Shift. Press Escape to exit.
3. Draw a box on the frame and ask the agent for a change, or double-click a caption to edit
   it directly. The **Captions** menu also lists titles at the playhead. Set the text, size
   and color, drag on the picture to reposition the title, then choose **Apply**. To remove
   only part of a caption, select that interval, clear the text and choose **Delete caption**.
4. The timeline highlights the latest direct edit or all changes in the current agent request.
   Select a changed range above the preview
   to play it on a loop. Undo, redo and version history also work for drafts without an MP4.
5. Open another video in the sidebar. The pencil marks drafts. The six most recent
   in-progress videos and any unfinished requests stay in reach beyond the usual eight rows.
   Returning restores the playhead, selection, loop, unfinished caption and unsent message,
   including its attachments and take count. A request typed beside a box reopens at the box.
   The last 48 views and older unfinished drafts survive a restart. Playback resumes paused.
   The editor restores mute, zoom, the selected media and the version being inspected when
   available. It drops references to missing attachments and leaves all sends and saves
   to the user. If an agent saved a different revision, the board shows the latest picture
   and keeps the pending text. Copy the text before canceling to apply it to a different revision.
6. Choose **Export** in the editor or on a board card. Saving, approving, selecting a take
   and navigating history update the preview without starting a full encode. Export reuses a
   verified MP4 when available. Otherwise, it builds the revision you requested and asks
   where to save it. You can keep editing or open another video. If you make a newer edit,
   the requested copy stays available and the newer draft stays active. Stopping an export
   leaves the last completed file intact. Export keeps alternate takes available for comparison.
   Marking an item **Done** can remove unused takes.

On an ordinary uploaded video, the first direct edit or request about a range or box saves
an editable film with a separate output name. The original video remains available. A preview
can show an edit while it is being saved. If the revision has changed, the board drops that
preview and reports the conflict. Scene templates and format-specific workflows keep their
own request paths.

To overlay text on an existing video, select it and choose **Add caption**. The editor opens
a temporary film. Cancel to leave the source alone. Apply to save the edit with a new output
name. Pixels already baked into the footage stay together. Each item has one live film. Existing
renderer commands and scene templates remain available.

## Author a film

The public data model and helpers are in [composition.ts](../src/core/composition.ts).
A trusted authoring script can assemble plain data with TypeScript functions. Only the JSON
is loaded by the editor. Cutfac does not execute scripts, JSX, shaders or markup from that file.

```ts
import { defineScene, defineVideo, type Visual } from "./src/core/composition.ts";

function title(text: string, size: number): Visual {
  return {
    kind: "text",
    id: "title",
    text,
    size,
    color: "#faf2e0",
    x: 540,
    y: 880,
    toY: 800,
    easing: "easeOut",
  };
}

const film = defineVideo({
  version: 1,
  output: "[9x16] Study.mp4",
  width: 1080,
  height: 1920,
  fps: { num: 30, den: 1 },
  scenes: [
    defineScene({
      id: "opening",
      frames: 360,
      background: "#101f3b",
      layers: [title("첫 장면", 95)],
    }),
    defineScene({
      id: "middle",
      frames: 90,
      background: "#18314b",
      layers: [title("지금 이 순간", 128)],
    }),
  ],
});
```

Pass `film` to `compose`. For local scripts in the repository, use `saveFilm(item, film, revision)`
from [compositionStore.ts](../src/core/compositionStore.ts) inside the workspace Effect layer.
On creation pass `undefined` for the revision. An agent can also write the same JSON in the item
folder and call `compose` to validate the saved document. Use the tool for concurrent edits.

### Timing and placement

- Frames start at zero. A range includes `from` and excludes `until`. At 30 fps the middle
  scene above spans 12–15 seconds, frames `[360, 450)`. Layer ranges are relative to their
  own scene. A one-frame range is `{ "from": 360, "until": 361 }`.
- Use `{ "num": 30000, "den": 1001 }` for the common fractional rate. `frameAt` floors
  seconds, `frameUntil` rounds the exclusive end up, `secondsAt` converts a frame boundary and
  `sampleAt` rounds an absolute boundary at 48 kHz. Compute sample counts by subtracting two boundaries. The conversion results carry
  distinct TypeScript units for scene, timeline and source frames, lengths, seconds and samples.
  Numeric literals in a film still follow the field's unit. Arithmetic on numbers can discard a
  unit, so use the boundary helpers in [compositionTime.ts](../src/core/compositionTime.ts).
- Each scene has a stable `id`, frame count, `#RRGGBB` background and back-to-front `layers`.
  Layer IDs are unique within their scene. Position `x` and `y` give the center in canvas pixels.
  A layer can move to `toX` and `toY` between the first and last visible frames. The default
  easing is `linear`. Other options are `easeIn`, `easeOut`, `easeInOut` and `spring`. Opacity
  runs from 0 to 1. Optional scene grading and blur, layer transforms, styled boxes and images,
  and 3D layers are described in [Look, transforms and 3D](#look-transforms-and-3d).
- `text` uses `text`, `size` in pixels and `color`. Use explicit newlines for up to five lines.
  The centered text surface is one canvas wide. Long lines can clip. The bundled Pretendard Bold
  face works for Korean and Latin text. Verify other scripts or supply a transparent PNG.
  For a partial edit, `motion: {from, until}` keeps the original easing interval while
  `from` and `until` limit visibility. A cut can leave the beginning or end of that motion
  outside the clip. Adjacent captions with `linked: true`, the same ID and the same text form one cue
  across a cut.
- `box` uses `width`, `height` and `color`. `image` uses `width`, `height` and `src`.
  Images stretch to their rectangle by default; `fit` can crop or letterbox them. A scene's
  `video` fills the canvas with a center crop. The last video frame holds if the clip runs out.
  `fadeIn` and `fadeOut` count frames from and to black. Leave a frame at full brightness.
- A film can have `music` and each scene can have `audio` as well as the video's sound.
  Tracks use item-relative `src`, optional source `offset` in frames and `volume` from 0 to 1.
  A replacement can retain the previous video's sound as `clipAudio`. When present, that track
  supplies the clip sound. Set its volume to 0 to silence it. Sources mix additively. Leave
  headroom to prevent clipping. Keep the generated `clip`, `originId`, `speed`, `phase` and
  fade offsets when editing an existing shot. These keep selections and source clocks stable.
  For portable playback prefer H.264/AAC MP4, WAV, PNG and JPEG. Preview depends on local codecs.
- Keep assets immutable under `references/` and use a new path when replacing one. History saves
  the composition and a content-addressed copy of referenced assets. If a source changes or
  goes missing, selecting an older draft can relink to those bytes. The editor leaves the
  newer file alone. A large asset's first save includes copying and hashing it.

### Look, transforms and 3D

See the [field reference and examples](composition-look.md) for scene grading, layer transforms,
box and image styling, and 3D panels. These optional fields use the [GPU renderer](#gpu-films).

## Agent workflow

1. Read `compose({ id })`. It returns the film, revision, published status and review ranges in `changes`.
   When there is a previous export, `sinceExport` covers all changes since that export.
   `selections` maps open requests to current scene IDs, global frame ranges and any normalized box.
   Each layer hit gives a `sceneId` and `layerId`. If the user marked one layer, the box follows
   it as it moves. A removed or ambiguous selection can appear in `unavailableSelections`.
   Ask the user to mark that part again before editing it.
2. For a clip edit send `compose({ id, revision, command })` with the current selection.
   The board uses the same [typed commands](../src/core/clipCommands.ts). For other local
   changes send `compose({ id, revision, patch })`. The patch carries a global
   frame range and the changed scenes in full. Keep their IDs and durations. Include
   `feedbackId` to bind the edit to an open request and its latest selection. The tool
   checks for changes outside the interval and returns `updated.revision` and `updated.changes`.
   For a new film, a global rearrangement or new project settings, send the complete `film`.
   Use `composition.revision` from that response. Saves leave the last MP4 alone.
   After a conflict, read again before modifying the film.
3. Use the exact **live** revision for `render`, including for [GPU films](#gpu-films).
   `render({ id, composition: revision, range: { from: 360, until: 361 }, focus: 360 })`
   makes a one-frame review MP4. Extend `until` for a clip. The range is in global frames
   `[from, until)`; `focus` is an optional frame. While `status` is `running`, repeat
   `render({ id })` to wait up to 40 seconds per call. On success report `revision`, `digest`,
   `mixed`, `reuse.encoded` and `reuse.reused` when available. Inspect the returned `output`
   with `review_media({ id, file: output, times: [0], transitions: [] })` for a still or use
   clip-relative seconds for a longer range. These files under `review/ranges/` never replace
   the master. Don't call `verify_item` on a range or count it as delivery.
4. For alternatives, derive each take from the same original using the latest revision.
   Call `save_variant` before the next edit; its optional `revision` defaults to this session's
   last `compose` revision. On conflict read again. Review matching clips while each take is
   live and compare them. To keep only part, recompose that range from the original. Resolve
   the comparison once after all takes; the board shows the original until the user picks.
   Picking or restoring a take makes it live. Read `compose` again before rendering it; a
   saved revision alone isn't a render target. File renderers still supply rendered versions.
5. Only for a user-requested final MP4, call `render({ id, composition: revision, publish: true })`.
   `publish: true` writes the local master; it is required for full GPU renders and must never
   accompany `range`. Older CPU calls may omit it. Wait as above. After success, call
   `check_style_frames` with the production `feedbackId` for approved artwork, `verify_item`
   and `review_media` on the master, including the changed material and neighboring frames.
   Fix any problems and repeat before reporting completion.

For a live request the attached still and up to six seconds of video come from the selected
revision. The box can refer to a frame outside that clip. Use the complete range in `selections`
to scope the edit. A selection captured before another edit may have an older revision. Locate
the same content in the latest film before applying the request. A range follows the original
clip through a cut or speed change. Comparing takes plays the corresponding range in each.

### Clip commands

For a request to replace the picture, take `feedbackId` and `range` from the same entry in
`selections`. At 30 fps an offset of 540 starts at second 18 in the replacement.

```ts
import type { ClipCommand } from "./src/core/clipCommands.ts";

const command = {
  kind: "replace",
  feedbackId: selection.feedbackId,
  range: selection.range,
  src: "references/cutaway.mp4",
  offset: 540,
  keepAudio: true,
  keepLayers: true,
} satisfies ClipCommand;
```

| Command                                 | Fields and behavior                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `split` or `insert`                     | Use a timeline frame `at`. Inserting needs a new `scene` with an unused ID.                                                                 |
| `trim` or `delete`                      | Keep only `range` or remove it. The result must contain at least one frame.                                                                 |
| `replace`                               | Use `range` and a video `src`. The source must cover the selected duration from `offset`.                                                   |
| `speed`                                 | Use `range` and a `rate` of 0.5–2. The clip's picture, audio and layer timing move together.                                                |
| `volume`                                | Use `range`, a `level` of 0–1 and optionally `track` set to `clip` or `voice`.                                                              |
| `move`, `resize`, `text`, `removeLayer` | Use `range`, `sceneId` and `layerId`. Supply pixel deltas `dx` and `dy`, dimensions `width` and `height`, or the new `text` as appropriate. |
| `caption`                               | Use `range` and a `caption` object. Include the existing `sceneId` to edit a title.                                                         |

### Scene patches

For example, the following patch places an image over just the first second of the middle
scene from the example above. The revision comes from the latest read. Keep the source image
in the item's references folder.

```ts
import type { ScenePatch } from "./src/core/compositionPatch.ts";

const patch = {
  range: { from: 360, until: 390 },
  scenes: [
    {
      id: "middle",
      frames: 90,
      background: "#18314b",
      layers: [
        title("지금 이 순간", 128),
        {
          kind: "image",
          id: "cutaway",
          src: "references/detail.png",
          width: 1080,
          height: 1920,
          x: 540,
          y: 960,
          until: 30,
        },
      ],
    },
  ],
} satisfies ScenePatch;
```

Global frames 360–389 correspond to local frames 0–29. For a change across a cut, send both
scenes with their own local layer ranges. The board joins adjacent changes into one loop for
review. The tool still reports the individual ranges. Changes to a scene's entire video,
soundtrack, background, `grade` or `blur` require a range that covers the scene.

When the read revision has a verified MP4, the board can extract request attachments directly
from its pinned copy. A clip starting on a scene boundary can copy the video stream. For other
starts the board encodes the requested excerpt. It checks the stream and frame count and falls
back to rendering from the revision if the master or extract fails verification.

## How it works

The board, MCP server and exporter decode the same Effect Schema. Under sustained load the
board may render a large preview at lower resolution during playback. Positions, sizes and
hit targets stay in film coordinates. Pausing restores display resolution. Exports always
use the full requested size.

Editors in one workspace share cache budgets of 72 MiB for layer bitmaps and 64 MiB for
video frames, separate from the sheets and stills below. Comparison panes share a further
48 MiB for their own layer bitmaps and video frames. These are image caches, not GPU memory
limits. The loader reserves space for visible layers before prefetch,
cancels obsolete requests and closes evicted bitmaps. Switching editors cancels outstanding
bitmap requests. Closing the workspace releases its images.

The editor can show a temporary source picture under the current overlays. A 12-second
overview sheet samples 10 frames per second at up to 224 pixels per frame on the longer edge.
A 2-second detail sheet samples 15 at up to 352 pixels. Active dragging prioritizes the
direction of travel. A fast sweep across an unvisited stretch can briefly reuse an existing
timeline thumbnail. The editor skips that fallback for clicks, zoomed timelines and stopped
seeks. The workspace shares up to 48 MiB of decoded sheets across its editors. The server runs at most
two extractions and retains up to twelve compressed sheets of at most 2 MiB each for a minute.

Playback and seeking can use AVC (H.264) in MP4, M4V or MOV and VP9 in WebM up to
3840 × 2160 or 2160 × 3840. [Mediabunny](../web/public/third-party-notices.txt) demuxes
the actual track. WebCodecs must support its validated configuration. The preview matches
source presentation timestamps to the playhead after applying clip offset and speed.
Not every transform or variable-frame-rate source supports exact matching. Unsupported or
too costly sources use native playback where playable. This isn't a WebGPU failure.

The main playhead takes priority. Each renderer shares two playback workers (including
standby and probing) and one scrub worker, each with at most one decoder. Posters and
thumbnail strips come last. A paused seek checks the exact frame cache first and
discards late results. Temporary pictures and unconfirmed native frames never enter that
cache or the MP4.

Comparison panes share a clock. Panes showing the same source frame share the picture even
when you switch the sound. Retimed tracks and MOV or WebM files get first use of the playback
workers. For extra views, Cutfac checks the timestamps of up to two native frames per feed,
with at most three such feeds. When several UHD clips start or loop between keyframes,
the first matching pictures can arrive late.

Each playback worker limits frames in transfer and in its ring buffer together to 12 frames
and 95.625 MiB. Pending and live frames together have a 191.25 MiB ceiling per worker,
counted as RGBA. Previews sharing a GPU device share 256 MiB for compositing, 256 MiB for
estimated scene targets and 512 MiB for modeled live GLB data, with one GLB parse at a time.
These budgets aren't measurements or caps on total RAM. They don't cover browser, native
decoder or driver allocations, or control when garbage collection runs. Unit tests cover
the transfer window, the ring and the three GPU budgets. The Metal check below measures only
what the main thread sees: total texture size, decoded frames, and each playback worker's
delivered frames not yet credited back. It can't see frames still inside a worker or split
GPU memory into these categories.

When an editor leaves the screen it stops playback and releases its media elements. A shared
24 MiB cache retains recent stills by revision, frame and pending layer state. The six most
recent views can reuse item and film data while fetching the latest state. Workspace changes
invalidate only the affected views when all changed paths belong to items. Reconnection and
workspace-wide changes refresh all views. Desktop snapshots are grouped over 100 ms and flushed on normal quit.
The active workspace and up to 20 others retain separate page bookmarks. The desktop stores
drafts in its local user data directory. The standalone board uses local storage for its
current origin. These snapshots are local to the device and are separate from version
history. One event stream carries edits for the active item, render status and
agent messages. A reconnect refreshes the active view. The editor rejects late responses
superseded by a newer update.

Only the local service rasterizes the escaped caption text with the bundled font and
[resvg-wasm](../web/public/third-party-notices.txt). The preview and encoder use the same
transparent PNG geometry. Video decoding, color conversion and image resampling can introduce
small pixel differences. Check the exported MP4 for the final colors. Cutfac exports
limited-range BT.709 SDR YUV 4:2:0. It converts supported HLG and PQ footage tagged as such
to SDR rather than preserving HDR.

Every saved film revision refers to pinned sources by content hash. The workspace memoizes
a hash only when the file's identity includes a device, inode, high-resolution change time,
modification time and size. On coarse filesystems it reads the bytes again. Treat the item
directory, including `history/compositions/revisions/` and `history/compositions/assets/`,
as the unit to copy or back up. Composition histories use JSON syntax in `history.yaml`, which
YAML 1.2 readers accept. The app also reads older block YAML.

The exporter splits each scene independently. Shots up to three seconds stay whole.
The usual grid for longer shots is three seconds. At up to the pixel rate of 1080p30,
multi-shot exports also keep video shots of up to six seconds together when every layer
lasts for the entire shot. For long footage at the same pixel rate, six-second windows
can split on one or two title edges, falling back to the middle for dense sequences. A small
change can invalidate a whole window. The gold marks on the timeline show the affected
intervals, which can be shorter than the segments the encoder needs.

A shared queue orders requested ranges ahead of full exports. It favors the focus
frame, raises a job's priority when a foreground request joins it and ages queued jobs to
prevent starvation. Cancelling one consumer keeps a shared encode alive for the others.
The last cancellation releases the work and scratch files. The process runs two to six
picture encodes and one or two audio mixes, depending on the available CPU count, with
workspace file claims coordinating separate processes.
Footage uses two to four filter threads per encode, depending on the available CPU count.

Segment keys include layer values, source bytes, frame rate, dimensions, local timing, fades,
encoder settings and FFmpeg build. Captions also include a font and rasterizer fingerprint.
Scene IDs and global positions leave independent pictures reusable. An audio gain change
remixes sound without re-encoding video. If the complete plan and verified master still match,
an identical export can also skip final assembly.

The MP4 path requires FFmpeg with libx264, AAC and the `setts` bitstream filter, plus ffprobe.
Each encoded part starts independently without B-frames. Video sampling keeps source timestamps
through frame-rate conversion, including fractional rates. Audio keeps the initial silence of a
delayed stream and compensates for timestamp gaps during a clip. Muxing copies the streams, restores consecutive
presentation timestamps on the rational time base and uses one continuous audio encode.
Before replacing the master, Cutfac checks stream properties, duration, frame count, revision,
source hashes, previous output and cancellation. The verified file is renamed into place.
Content checksums allow a missing or corrupt cache entry to be regenerated.

`CUTFAC_CACHE_MIB` sets the per-workspace persistent segment budget, 1024 by default.
Set it to 0 to discard saved segments at the end of a job. Scratch files, reviews, media
history and source assets are separate. With exports stopped, deleting `.cutfac/segments/`
only removes reusable work. Retain `history/`, `edits/` and the item files.

### GPU films

A film uses the GPU renderer when any scene has `grade` or `blur`, or when any layer uses `spring`,
transforms, styled box or image fields, or `scene3d`. Presence selects the path for the whole film,
including ordinary scenes; remove those fields to return to the FFmpeg pipeline above.

The preview draws those scenes with WebGPU. Cutfac Desktop's GPU renderer renders every segment of
a GPU film, including ordinary scenes, with WebGPU and encodes H.264 with WebCodecs. Sound stays on
the existing audio path as one continuous AAC track. Full exports and requested ranges are split
at scene and visible-layer boundaries and about three seconds at the normal rate; single-frame
stills are not split. Each encoded chunk stays within a strict 32 MiB limit, retrying in smaller
chunks if it would exceed that. Stills follow the same compatibility and reuse checks. The board's
render state reports `mixed` when a new AAC track was mixed rather than reused. Browsers without
WebGPU cannot preview GPU scenes.

GPU exports reuse only verified compatible pictures whose dependencies match, across edits,
reorders and variants, within the same cache budget as the FFmpeg path. They use the existing
render and export flows; there is no separate GPU command or agent path.

On macOS, `compose` can report `desktopRender` for a GPU film. `true` means a live Desktop
bridge is authorized for this item, not that the hardware can encode it. Desktop must have the
same canonical workspace open under the same OS user. The owning agent can use MCP `render`
during its run; a terminal agent can use it when no conflicting run is live. Only public board
export and download are blocked during the run. The agent needs no direct GPU or filesystem access
to the bridge.

If Desktop is missing, open that workspace in Cutfac Desktop on the same Mac. If authorization
expired, check the workspace and run ownership and read `compose` again before retrying.
If WebGPU or H.264 encoding is unavailable, use a compatible Mac or ask before changing the
look to avoid GPU features. Keep the draft and report the blocker, not a completed render.

A frame fits at most 8 visible 3D layers, whose panels cover at most 4096 × 4096 pixels in total and hold
at most 32 GLB models combined, within the per-layer limits above.

## Reproduce locally

Use a fresh folder per command. The demo uses the repository's sample footage. The final
comparison also uses the existing `samples/` Playwright installation and its Chromium.

```sh
bun tools/composition-demo.ts /tmp/cutfac-drafts --drafts
bun tools/composition-demo.ts /tmp/cutfac-study --versions
bun tools/composition-demo.ts /tmp/cutfac-matrix --matrix
bun tools/composition-demo.ts /tmp/cutfac-repeat --repeat
bun tools/composition-demo.ts /tmp/cutfac-clips --clips
bun tools/composition-demo.ts /tmp/cutfac-paired --paired
bun test test/composition*.test.ts test/clip*.test.ts
```

Open the first workspace in Cutfac. Compare the three 12–15 second titles in **여름 일기**.
Switch to **자막과 원본** to add a caption over a regular MP4 and back to check the selection.
The demo uses the local prompt queue so you can try it without calling an agent.
The `--drafts` run leaves the three takes ready to choose without making a master. Its CSV
separates the original save, context preparation, individual saves and comparison setup.
The `--versions` run also renders each take and selects one. Omit the flag for a single cut. The matrix covers mixed footage and graphics
at 1080 × 1920 at 30 and 60 fps, 2160 × 3840 at 30 fps, and a 60-second footage edit.
The repeated study runs twenty new captions and identical reruns. CSV output separates
saving and exporting, video frames encoded and reused, cache bytes and audio work. Cases
in one workspace can share audio. The clip study starts from a 14-second source. It measures
direct commands, a request bound to the selected frames, and explicit exports. Command times
include persistence and reading the live revision. UI drawing and model inference are excluded.
The paired study feeds the same titles and timing to the
sample browser renderer and this engine. They use different rasterizers and encoder presets.
The sample's clip-only row omits final assembly. Timings exclude agent response time.

Check mixed 4K playback on macOS with real Metal hardware and FFmpeg built with `libx264`
and `libvpx` (both VP8 and VP9):

```sh
bun tools/webgpu-milestone6-verify.ts
```

The strict default run uses an isolated synthetic 4K30 film with UHD AVC MP4 and 720p
MOV and WebM footage. The AVC MOV has B-frames and a variable frame rate and plays at
1.25×. The VP9 WebM starts at presentation timestamp (PTS) zero and plays at 0.75×.

Two separate 240 × 160 fixtures check metadata only at packet read, not at export:
`matrix-turn.mov` has 90° rotation and a 4:3 pixel aspect ratio, and `matrix-delay.webm`
starts VP9 at +250 ms. VP8 WebM exercises native playback in the GPU `CompositionPreview`,
not exact frame matching. These cases don't establish support for every profile or size.

Playback measurements count distinct canvas paints verified against source stamps and PTS,
not display scanout. An edit's held paint is the first canvas paint after the edit. It shows
the optimistic draft or the saved revision, whichever reaches the canvas first. The run reports
which one it was and whether it came before or after the save committed.

The three-pane check starts with matching clips, then shifts the in-points by one and two
seconds. It switches sound between panes, loops the selection and checks every submitted
picture against its source stamp, even before the player confirms it. Timing includes startup.

The run also checks history and full and range exports through Desktop. Add `--preview` to
skip exports or `--baseline` for diagnostics only on this checkout, not a legacy engine.

Check the MCP `render` loop through Desktop on macOS:

```sh
bun tools/webgpu-milestone5-verify.ts
bun tools/webgpu-milestone5-verify.ts --dev
```

The GPU chunk and cache check runs on macOS in a fresh isolated temporary workspace and app bundle:

```sh
bun tools/webgpu-milestone4-verify.ts
bun tools/webgpu-milestone4-verify.ts --dev
bun tools/webgpu-milestone4-verify.ts --large
```

`--dev` uses the development sidecar and Vite server. `--large` includes an export over 512 MiB
checked in a scoped temporary workspace.
