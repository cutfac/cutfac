# Render Engine — Remaining Work

Reference notes for follow-up work on the unified WebGPU render engine (current baseline as of `main`).

## Current baseline

- **Unified WebGPU compositor & export**: `web/src/lib/gpu/` + WebCodecs `VideoEncoder` + Mediabunny MP4 muxing, shared between live preview and hidden Electron desktop export.
- **Real-time 3D (`scene3d`)**: Three.js WebGPU renderer with `.glb` deterministic animation, PBR primitives, studio lighting, and zero-copy texture compositing alongside 2D layers and footage.
- **Post-processing & rich 2D**: `grade`, Dual-Kawase `blur`, `fade`, `scale`/`rotation`/`anchor`/`radius`/`gradient`/`border`/`shadow`, and `spring` easing in the composition schema.
- **Incremental segment reuse & agent loop**: segment-level GPU render caching (`compositionGpuCache`, `compositionGpuPlan`, `compositionGpuSegment`), live MCP desktop rendering, multi-variant comparison playback, partial range apply, and Undo/Redo.

## Known limits & stabilization

1. **Multi-4K staggered-start latency**: Starting 4–5 4K sources from different offsets simultaneously can add ~0.2–0.37s of initial frame / loop-wrap decode latency while staying within the current decoder memory budget.
2. **Same-ID item replacement ownership**: Re-verify render job ownership if an item is deleted and recreated with the same ID while a desktop render session is active.
3. **Live audio switching signal check**: Automated verification of live volume changes and per-variant audio switching against real audio output was blocked by macOS sandbox restrictions and still needs a sanctioned signal check.

## Remaining roadmap items

1. **Workspace-level incremental DAG (Stage 4)**: Extend segment-level caching into a unified dependency graph across live footage, 2D motion, 3D passes, and generated assets so unchanged upstream artifacts are reused across edits and variants.
2. **Expressiveness & post-FX**:
   - Alpha-channel video layers
   - 3D depth of field (DOF)
   - Additional WGSL post-FX and compositing primitives (LUTs, glow, masks, transitions)
