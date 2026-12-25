# Render Engine — Remaining Work

## Snapshot (009339e7d4)

Blood `0.0.22` port in progress, not parity with the pre-port contract below. For install, build,
and run, see [Quick start](../README.md#quick-start); use a fresh copy or disposable workspace
until proven.

- `packages/core/composition.blood` defines `items/<id>/composition.json` with `fps`, `width`,
  `height`, and `scenes` (`id`, `frames`, `source`, `captions`).
- `cutfac render <item_id> [--workspace DIR] [--output FILE]` ignores format `render` commands
  and runs `ffmpeg -y` with a solid black `lavfi` source (`-f lavfi -i color=c=black:...`) to
  write a placeholder H.264/MP4 (`libx264`, `yuv420p`, `+faststart`) at the composition's `fps`.
  **It silently overwrites** the output (default `[9x16] video.mp4`) with black frames and has no
  auto undo; pass a new, unused `--output` filename in a disposable workspace copy. Zero
  width/height use 1080/1920 respectively; nonpositive duration uses 1s. It does not compose scene
  `source` media or captions; this placeholder is distinct from the pre-port WebGPU renderer.
- `cutfac studio [--workspace DIR]` is the native GPU desktop UI, `cutfac serve [--workspace DIR]`
  is the local HTTP API (not a browser board), and `cutfac mcp [--workspace DIR]` is the MCP stdio
  server. For this placeholder, `ffmpeg` must be on `PATH` (it invokes only `ffmpeg`; `ffprobe` is
  for probing). The pre-port compositor/export, `scene3d`, post-processing, segment cache, and
  scene-rendering protocol are not implemented.

## Pre-port reference contract (680c47787e)

This is the pre-port contract from commit `680c47787e`, not a description of the snapshot above.

### Baseline recorded at `680c47787e`

- **Unified WebGPU compositor & export**: `web/src/lib/gpu/` + WebCodecs `VideoEncoder` +
  Mediabunny MP4 muxing, shared between live preview and hidden Electron desktop export.
- **Real-time 3D (`scene3d`)**: Three.js WebGPU renderer with `.glb` deterministic animation, PBR
  primitives, studio lighting, and zero-copy texture compositing alongside 2D layers and footage.
- **Post-processing & rich 2D**: `grade`, Dual-Kawase `blur`, `fade`,
  `scale`/`rotation`/`anchor`/`radius`/`gradient`/`border`/`shadow`, and `spring` easing in the
  composition schema.
- **Incremental segment reuse & agent loop**: segment-level GPU render caching
  (`compositionGpuCache`, `compositionGpuPlan`, `compositionGpuSegment`), live MCP desktop
  rendering, multi-variant comparison playback, partial range apply, and Undo/Redo.

### Known limits & stabilization

1. **Multi-4K staggered-start latency**: Starting 4–5 4K sources from different offsets
   simultaneously can add ~0.2–0.37s of initial frame / loop-wrap decode latency while staying
   within the current decoder memory budget.
2. **Same-ID item replacement ownership**: Re-verify render job ownership if an item is deleted and
   recreated with the same ID while a desktop render session is active.
3. **Live audio switching signal check**: Automated verification of live volume changes and
   per-variant audio switching against real audio output was blocked by macOS sandbox
   restrictions and still needs a sanctioned signal check.

### Remaining roadmap items

1. **Workspace-level incremental DAG (Stage 4)**: Extend segment-level caching into a unified
   dependency graph across live footage, 2D motion, 3D passes, and generated assets so unchanged
   upstream artifacts are reused across edits and variants.
2. **Expressiveness & post-FX**:
   - Alpha-channel video layers
   - 3D depth of field (DOF)
   - Additional WGSL post-FX and compositing primitives (LUTs, glow, masks, transitions)
