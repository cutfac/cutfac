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

These optional fields use the WebGPU compositor. Any film containing one takes the GPU path;
films without them keep the existing paths (see [GPU films](#gpu-films)).

- Scene `grade` applies to the whole frame, including video and every layer: `exposure` -4 to 4
  (default 0), `contrast` 0–3 (default 1), `saturation` 0–3 (default 1), `temperature` -1 to 1
  (default 0; cool to warm), `tint` -1 to 1 (default 0; green to magenta) and `vignette` 0–1
  (default 0). Scene `blur` takes `{ radius }` from 0 to 64 pixels and blurs the whole frame.
  `grade` and `blur` belong to the whole scene, so a partial patch cannot change them unless it
  covers the scene.
- Every layer accepts `scaleX` and `scaleY` (default 1), targets `toScaleX` and `toScaleY`, all
  from 0.01 to 16; `rotation` (default 0) and `toRotation` in degrees from -3600 to 3600; and
  `anchorX` and `anchorY` from 0 to 1 (default 0.5), the pivot for scale and rotation. They
  interpolate between the first and last visible frames like `x`/`y`, using the layer's `easing`,
  which adds `"spring"` to the existing curves. `spring` can overshoot before settling on its
  target.
- A `box` accepts `radius` from 0 to 2048 pixels; `gradient: { to, angle? }` for a linear
  gradient from `color` to `to` at `angle` in degrees, -360 to 360 (default 0);
  `border: { color, width }` with width up to 128 pixels; and
  `shadow: { color, blur, offsetX?, offsetY?, opacity? }` with blur up to 256, offsets -512 to
  512 (default 0) and opacity 0 to 1 (default 1).
- An `image` accepts `radius` from 0 to 2048 pixels for rounded corners and `fit`: `"stretch"`
  (default), `"cover"` to fill and crop, or `"contain"` to letterbox inside its rectangle.
- A `scene3d` layer draws a 3D view into its layer panel (`x` and `y` give the center; `width` and
  `height` are canvas pixels) and accepts the layer transforms above. `background` is
  `"transparent"` (default) or `#RRGGBB`. `environment` is `"studio"` (default) or `"none"`.
  `toneMappingExposure` from 0.1 to 4 (default 1) sets tone-mapping exposure for the panel. It
  is separate from scene `grade.exposure` (-4 to 4, default 0), which grades the whole frame.
- Every `scene3d` layer requires `camera`, with required `fov` (1 to 175 degrees), `position`
  and `target` (3D vectors that must differ). Optional camera fields are `up` (default
  `[0, 1, 0]`, non-zero and not parallel to the view), `near` and `far` clipping planes (defaults
  0.1 and 1000; `far` must exceed `near`), and `orbit: { target, radius, azimuthDeg,
  elevationDeg }`. `orbit` places the camera around `orbit.target` instead of the static
  `position` and `target`; `toOrbit` requires `orbit`, and `orbit` cannot be combined with
  `toPosition` or `toTarget`. Without `orbit`, `toPosition` and `toTarget` animate the camera
  across the layer's motion with its easing; `toOrbit` animates the orbit the same way.
- `lights` is optional and takes up to 8 entries of kind `ambient`, `hemisphere`, `directional`,
  `point` or `spot`. `objects` is required and may be empty; it takes up to 32 entries, each with
  a unique stable `id`, optional `visible`, and transform `position`, `rotation` (XYZ Euler
  radians), `scale` (a number or `[x, y, z]`, each component with magnitude 0.001 to 1000) with
  targets `toPosition`, `toRotation` and `toScale`, plus `castShadow` and `receiveShadow`. Field
  shapes for lights, transforms and materials are in
  [gpu-scene3d-types.ts](../web/src/lib/gpu/gpu-scene3d-types.ts).
- A `primitive` object uses `shape`: `"box"`, `"sphere"`, `"cylinder"`, `"torus"` or `"plane"`,
  optional `size: [x, y, z]` and PBR `material`: `color`, `metalness`, `roughness`, `emissive`,
  `emissiveIntensity`, `opacity`, `wireframe`.
- A `glb` object uses an item-relative `src` ending in `.glb` or `.gltf`. The file must be
  self-contained: buffers and images embedded in GLB chunks or data URIs, with no external URLs
  or sidecar files. The file may be at most 128 MiB, with at most 256 images and 256 textures;
  embedded images must be static PNG, JPEG or WebP (no animated images), at most 8192 pixels per
  side and at most 32 Mi pixels total per model. Live models share an estimated 512 MiB memory
  budget, separate from the 512 MiB per-export MP4 cap. Optional fields are `clipName` (the first
  clip when omitted; a missing named clip is an error), `clipSpeed` (-16 to 16, default 1),
  `clipOffset` in seconds (-3600 to 3600, default 0), `clipLoop` (default true) and
  `normalizeHeight` (0.001 to 1000), which scales the model to that height, rests its base on
  `y = 0` and centers it in X/Z. Clip time is `clipOffset + elapsed × clipSpeed`, where elapsed
  runs from the layer's motion origin; `clipLoop: false` clamps at the clip end. Speed commands
  recalculate `clipSpeed` and `clipOffset`; preserve the returned values, not the originals. Put
  user-supplied models under `references/` and treat them as immutable.

The example below is self-contained: it needs no images, footage or model files. Save the
resulting JSON as `composition.json` and call `compose` to validate it, or pass `film` to
`saveFilm` from a local script. Replace the primitive with a `glb` object or add images to use
user assets.

```ts
import { defineScene, defineVideo } from "./src/core/composition.ts";

const film = defineVideo({
  version: 1,
  output: "[9x16] Look and turntable.mp4",
  width: 1080,
  height: 1920,
  fps: { num: 30, den: 1 },
  scenes: [
    defineScene({
      id: "look",
      frames: 60,
      background: "#101f3b",
      grade: {
        exposure: 0.35,
        contrast: 1.15,
        saturation: 1.2,
        temperature: 0.15,
        tint: -0.1,
        vignette: 0.45,
      },
      blur: { radius: 6 },
      layers: [
        {
          kind: "box",
          id: "card",
          x: 540,
          y: 960,
          width: 760,
          height: 440,
          color: "#ffb000",
          radius: 48,
          gradient: { to: "#ff4d6d", angle: 90 },
          border: { color: "#fff8e7", width: 12 },
          shadow: { color: "#000000", blur: 36, offsetY: 24, opacity: 0.5 },
          rotation: -12,
          toRotation: 12,
          scaleX: 0.8,
          toScaleX: 1,
          anchorX: 0.5,
          anchorY: 0.5,
          easing: "spring",
        },
        {
          kind: "text",
          id: "label",
          x: 540,
          y: 960,
          text: "Look\nand motion",
          size: 92,
          color: "#ffffff",
          scaleY: 0.8,
          toScaleY: 1,
          easing: "spring",
        },
      ],
    }),
    defineScene({
      id: "turntable",
      frames: 90,
      background: "#18314b",
      layers: [
        {
          kind: "scene3d",
          id: "stage",
          x: 540,
          y: 960,
          width: 1080,
          height: 1080,
          background: "transparent",
          environment: "studio",
          toneMappingExposure: 1.2,
          camera: {
            fov: 40,
            position: [0, 2.2, 5],
            target: [0, 0.5, 0],
            orbit: { target: [0, 0.5, 0], radius: 5, azimuthDeg: 0, elevationDeg: 15 },
            toOrbit: { target: [0, 0.5, 0], radius: 5, azimuthDeg: 120, elevationDeg: 15 },
          },
          lights: [
            { kind: "ambient", intensity: 0.8 },
            { kind: "directional", position: [3, 4, 5], intensity: 2 },
          ],
          objects: [
            {
              kind: "primitive",
              id: "ring",
              shape: "torus",
              size: [1.6, 0.5, 1.6],
              position: [0, 0.6, 0],
              rotation: [0.25, 0, 0],
              toRotation: [0.25, 3.14, 0],
              material: { color: "#f23012", metalness: 0.4, roughness: 0.3 },
            },
          ],
        },
      ],
    }),
  ],
});
```

To use user media, add entries such as these; the image and model paths are relative to the item
folder:

```ts
const imageLayer = {
  kind: "image",
  id: "photo",
  src: "references/photo.png",
  x: 540,
  y: 960,
  width: 640,
  height: 640,
  radius: 32,
  fit: "cover",
} as const;

const modelObject = {
  kind: "glb",
  id: "toy",
  src: "references/toy.glb",
  clipName: "Spin",
  clipSpeed: 1,
  clipOffset: 0,
  clipLoop: true,
  normalizeHeight: 2,
} as const;
```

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
3. For a film without GPU features, to check one frame call
   `render({ id, composition: revision, range: { from: 360, until: 361 } })` using the **new**
   revision. For a clip, extend `until`. Pass the returned `output` to `review_media` as `file`,
   with clip-relative times. Use `times: [0], transitions: []` for a still. These reviews live
   under `review/ranges/` and leave the master alone. For GPU features, see
   [GPU films](#gpu-films).
4. When the user requests a complete file: for a film without GPU features, call
   `render({ id, composition: revision, focus: 360 })` (focus is optional). If the job is running,
   call `render({ id })` to wait. Check `reuse.encoded` and `reuse.reused` on success. Verify the
   item and inspect the changed material and neighboring frames.
5. Derive each take from the same starting film, passing the latest revision to `compose` each
   time. Call `save_variant` after each save; `revision` is optional and defaults to the revision
   that MCP session's last `compose` returned, so it fails only if someone else edited in between
   (then compose again). To take only part of a take, the agent recomposes that range from the
   original; picking part of a saved version is a board action. Call `resolve_feedback` once at
   the end. The board shows the original while the user compares the takes. For a new project the
   first selection establishes the film. A file-based renderer still supplies rendered versions.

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

The board, MCP server and exporter decode the same Effect Schema. The board runs a display-sized
Canvas 2D preview from frame positions, synchronized native media and caption bitmaps. One
96 MiB budget splits between layer bitmaps (72 MiB) and paused video frames (24 MiB).
Editors in one workspace share completed images and frames within these limits. Switching
cancels outstanding bitmap requests. Closing the workspace releases its images.
Comparison panes share a further 48 MiB. The loader reserves space for visible layers before
prefetch, cancels obsolete requests and closes evicted bitmaps. Zooming the window changes
the working resolution. Exports use the full requested size. Native decoders, temporary
buffers and browser surfaces remain platform-managed.

The editor can show a temporary source picture under the current overlays. A 12-second
overview sheet samples 10 frames per second at up to 224 pixels per frame on the longer edge.
A 2-second detail sheet samples 15 at up to 352 pixels. Active dragging prioritizes the
direction of travel. A fast sweep across an unvisited stretch can briefly reuse an existing
timeline thumbnail. The editor skips that fallback for clicks, zoomed timelines and stopped
seeks. The workspace shares up to 48 MiB of decoded sheets across its editors. The server runs at most
two extractions and retains up to twelve compressed sheets of at most 2 MiB each for a minute.

A paused seek first checks the exact frame cache. A dedicated worker uses
[Mediabunny](../web/public/third-party-notices.txt) and WebCodecs to decode from a random
access point for unrotated, square-pixel AVC MP4 or M4V sources up to 1920 × 1088 coded
pixels or equivalent. It drops only disposable AVC slices before the target. Compressed
reads use an 8 MiB cache. Hovering over a paused timeline can prepare one target without
moving the playhead. A newer seek cancels the previous one and discards late frames.
The native player handles playback and other sources, and starts a fallback seek if the
worker takes over 120 ms. Temporary previews never enter the exact frame cache or the MP4.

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
small pixel differences. The MP4 is the reference for final review. The exporter targets
SDR, converting each part to limited-range BT.709 YUV 4:2:0. Use SDR sources. HDR tone
mapping is not supported.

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
The last cancellation releases the work and scratch files. The process runs up to two
picture encodes and one audio mix, with workspace file claims coordinating separate processes.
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

A scene uses the GPU renderer when it has `grade` or `blur`, or when a layer uses `spring`,
transforms, styled box or image fields, or `scene3d`. Presence selects the path even at a neutral
value; remove those fields to return to the FFmpeg pipeline above.

The preview draws those scenes with WebGPU. Cutfac Desktop's GPU renderer draws frames with
WebGPU and encodes H.264 with WebCodecs (up to 512 MiB per export), while sound uses the existing
audio path. Browsers without WebGPU cannot preview GPU scenes. Rendering or exporting them
requires Cutfac Desktop: the CLI and a standalone headless server have no GPU renderer, so
`render` reports that the film needs Cutfac Desktop.

Cutfac Desktop refuses export while an agent run is active: finish the agent run first, then
export from Cutfac Desktop. Defer output-dependent verify/review (and `check_style_frames` for a
production) until the MP4 exists, and do not claim the video done until export completes. A frame
fits at most 8 visible 3D layers, whose panels cover at most 4096 × 4096 pixels in total and hold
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
