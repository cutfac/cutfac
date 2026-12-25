# Look, transforms and 3D

> **Pre-port reference contract — historical.** Preserves the optional look, transform and 3D
> fields from commit `680c47787e` (`compositionScene.ts`, `compositionScene3d.ts`,
> `compositionFields.ts`, `web/src/lib/gpu/gpu-scene3d-types.ts`; absent from the Blood tree).
> Commit `009339e7d4` is a Blood `0.0.22` port in progress (integer `fps`, `captions` instead of
> `layers`, black placeholder FFmpeg export at `packages/core/media.blood:299`) with no
> look/3D schema, so it is incompatible with the JSON below. For current setup/copies see
> [Quick start](../README.md#quick-start); current `render`/`review` (`packages/cli/main.blood`) call `ffmpeg` from `PATH`. Film contract: [Editable films](compositions.md).

In the pre-port format, these optional fields used the WebGPU compositor. Any film containing
one took the GPU path for the whole film; films without them kept the existing paths (see
[GPU films](compositions.md#gpu-films)).

- Scene `grade` applies to the whole frame, including video and every layer: `exposure` -4 to 4
  (default 0), `contrast` 0–3 (default 1), `saturation` 0–3 (default 1), `temperature` -1 to 1
  (default 0; cool to warm), `tint` -1 to 1 (default 0; green to magenta) and `vignette` 0–1
  (default 0). All six `grade` fields are optional. Scene `blur` takes `{ radius }` from 0 to
  64 pixels and blurs the whole frame. `grade` and `blur` belong to the whole scene, so a
  partial patch cannot change them unless it covers the scene.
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
  512 (default 0) and opacity 0 to 1 (default 1). In `gradient`, only `to` is required and
  `angle` is optional; in `border`, both `color` and `width` are required; in `shadow`, `color`
  and `blur` are required.
- An `image` accepts `radius` from 0 to 2048 pixels for rounded corners and `fit`: `"stretch"`
  (default), `"cover"` to fill and crop, or `"contain"` to letterbox inside its rectangle.
- A `scene3d` layer draws a 3D view into its layer panel (`x` and `y` give the center; `width` and
  `height` are canvas pixels) and accepts the layer transforms above. `background` is
  `"transparent"` (default) or `#RRGGBB`. `environment` is `"studio"` (default) or `"none"`.
  `toneMappingExposure` from 0.1 to 4 (default 1) sets tone-mapping exposure for the panel. It
  is separate from scene `grade.exposure` (-4 to 4, default 0), which grades the whole frame.
- Every `scene3d` layer requires `camera`, with required `fov` (1 to 175 degrees), `position`
  and `target` (3D vectors; around `orbit`, these static fields may coincide). Optional camera
  fields are `up` (default `[0, 1, 0]`, non-zero and not parallel to the view), `near` and
  `far` clipping planes (`near` default 0.1; `far` must exceed `near` when given; omitted `far`
  defaults to `max(near + 0.1, 1000)`), and `orbit: { target, radius, azimuthDeg, elevationDeg
  }`. `orbit` places the camera around `orbit.target` instead of the static `position` and
  `target`; `toOrbit` requires `orbit`, and `orbit` cannot be combined with `toPosition` or
  `toTarget`. Without `orbit`, `toPosition` and `toTarget` animate the camera across the
  layer's motion with its easing; `toOrbit` animates the orbit the same way. Vector coordinates
  range from -16,384 to 16,384. Schema bounds for the clipping planes are 0.001 to 100,000,
  and for `orbit` are `radius` 0.001 to 100,000, `azimuthDeg` -3600 to 3600 and `elevationDeg`
  -89.9 to 89.9. Pose checks use the computed orbit position when `orbit` is present (and the
  computed `toOrbit` pose at the final frame), otherwise the static `position`/`target` and
  `toPosition`/`toTarget`. The checked camera position and target must differ, and `up` must be
  non-zero and not align with the view.
- `lights` is optional and takes up to 8 entries of kind `ambient`, `hemisphere`, `directional`,
  `point` or `spot`. `objects` is required and may be empty; it takes up to 32 entries, each with
  a unique stable `id`, optional `visible`, and transform `position`, `rotation` (XYZ Euler
  radians), `scale` (a number or `[x, y, z]`, each component with magnitude 0.001 to 1000) with
  targets `toPosition`, `toRotation` and `toScale`, plus `castShadow` and `receiveShadow`.
  The pre-port TypeScript field declarations for lights, transforms and materials were in
  `web/src/lib/gpu/gpu-scene3d-types.ts` (not present in the native Blood tree). Their schema
  shapes were:
  - Light kinds: `ambient` accepts optional `color` (`#RRGGBB`) and `intensity` (0–100);
    `hemisphere` accepts optional `skyColor` and `groundColor` (`#RRGGBB`), `intensity` (0–100)
    and `position` (no `color`); `directional` requires `position` and accepts optional `color`,
    `intensity`, `target`, `castShadow`, `shadowMapSize` (integer 64–4096), `shadowBounds`
    (0.01–1000) and `shadowBias` (-1 to 1); `point` requires `position` and accepts optional
    `color`, `intensity`, `distance` (0–100,000), `decay` (0–10) and `castShadow`; `spot`
    requires `position` and accepts optional `color`, `intensity`, `target`, `angle` (0.001 to
    π/2), `penumbra` (0–1), `distance` (0–100,000), `decay` (0–10) and `castShadow`.
  - Vector components are finite numbers from -16,384 to 16,384; rotation vector components are
    -3600 to 3600; scale components are between -1000 and -0.001 or between 0.001 and 1000.
    Object and primitive `id` values use the name rule (1–96 letters, numbers, `_` or `-`) and
    must be unique within `objects`. `size` vectors on a primitive have components from 0.001 to
    1000. Optional `visible`, `castShadow` and `receiveShadow` are booleans.
- A `primitive` object uses `shape`: `"box"`, `"sphere"`, `"cylinder"`, `"torus"` or `"plane"`,
  optional `size: [x, y, z]` and PBR `material`: `color`, `metalness`, `roughness`, `emissive`,
  `emissiveIntensity`, `opacity`, `wireframe`. `material` is optional and all its fields are
  optional: colors (`color`, `emissive`) are `#RRGGBB`, `metalness`, `roughness` and `opacity`
  are 0–1, `emissiveIntensity` is 0–100, and `wireframe` is a boolean.
- A `glb` object uses an item-relative `src` ending in `.glb` or `.gltf`. The file must be
  self-contained: buffers and images embedded in GLB chunks or data URIs, with no external URLs
  or sidecar files. The file may be at most 128 MiB, with at most 256 images and 256 textures;
  embedded images must be static PNG, JPEG or WebP (no animated images), at most 8192 pixels per
  side and at most 32 Mi pixels total per model. Live models share an estimated 512 MiB memory
  budget, separate from export chunk limits. Optional fields are `clipName` (the first
  clip when omitted; a missing named clip is an error), `clipSpeed` (-16 to 16, default 1),
  `clipOffset` in seconds (-3600 to 3600, default 0), `clipLoop` (default true) and
  `normalizeHeight` (0.001 to 1000), which scales the model to that height, rests its base on
  `y = 0` and centers it in X/Z. Clip time is `clipOffset + elapsed × clipSpeed`, where elapsed
  runs from the layer's motion origin; `clipLoop: false` clamps at the clip end. Speed commands
  recalculate `clipSpeed` and `clipOffset`; preserve the returned values, not the originals. Put
  user-supplied models under `references/` and treat them as immutable. `clipName` is a
  non-empty string of at most 256 characters, and `clipName`/`clipSpeed`/`clipOffset`/
  `clipLoop`/`normalizeHeight` are all optional. Local file paths follow the item-relative path
  rule from [Editable films](compositions.md#pre-port-schema-limits) (non-empty, at most 512
  characters).

The example below is self-contained: it needs no images, footage or model files. In the pre-port
implementation it could be saved as `composition.json` and validated with `compose`, or passed
as `film` to `saveFilm` from a local script (`src/core/compositionStore.ts`). It is preserved
here as canonical pre-port JSON, not a claim that the current Blood parser accepts it. Replace
the primitive with a `glb` object or add images to use user assets.

```json
{
  "version": 1,
  "output": "[9x16] Look and turntable.mp4",
  "width": 1080,
  "height": 1920,
  "fps": { "num": 30, "den": 1 },
  "scenes": [
    {
      "id": "look",
      "frames": 60,
      "background": "#101f3b",
      "grade": {
        "exposure": 0.35,
        "contrast": 1.15,
        "saturation": 1.2,
        "temperature": 0.15,
        "tint": -0.1,
        "vignette": 0.45
      },
      "blur": { "radius": 6 },
      "layers": [
        {
          "kind": "box",
          "id": "card",
          "x": 540,
          "y": 960,
          "width": 760,
          "height": 440,
          "color": "#ffb000",
          "radius": 48,
          "gradient": { "to": "#ff4d6d", "angle": 90 },
          "border": { "color": "#fff8e7", "width": 12 },
          "shadow": { "color": "#000000", "blur": 36, "offsetY": 24, "opacity": 0.5 },
          "rotation": -12,
          "toRotation": 12,
          "scaleX": 0.8,
          "toScaleX": 1,
          "anchorX": 0.5,
          "anchorY": 0.5,
          "easing": "spring"
        },
        {
          "kind": "text",
          "id": "label",
          "x": 540,
          "y": 960,
          "text": "Look\nand motion",
          "size": 92,
          "color": "#ffffff",
          "scaleY": 0.8,
          "toScaleY": 1,
          "easing": "spring"
        }
      ]
    },
    {
      "id": "turntable",
      "frames": 90,
      "background": "#18314b",
      "layers": [
        {
          "kind": "scene3d",
          "id": "stage",
          "x": 540,
          "y": 960,
          "width": 1080,
          "height": 1080,
          "background": "transparent",
          "environment": "studio",
          "toneMappingExposure": 1.2,
          "camera": {
            "fov": 40,
            "position": [0, 2.2, 5],
            "target": [0, 0.5, 0],
            "orbit": { "target": [0, 0.5, 0], "radius": 5, "azimuthDeg": 0, "elevationDeg": 15 },
            "toOrbit": { "target": [0, 0.5, 0], "radius": 5, "azimuthDeg": 120, "elevationDeg": 15 }
          },
          "lights": [
            { "kind": "ambient", "intensity": 0.8 },
            { "kind": "directional", "position": [3, 4, 5], "intensity": 2 }
          ],
          "objects": [
            {
              "kind": "primitive",
              "id": "ring",
              "shape": "torus",
              "size": [1.6, 0.5, 1.6],
              "position": [0, 0.6, 0],
              "rotation": [0.25, 0, 0],
              "toRotation": [0.25, 3.14, 0],
              "material": { "color": "#f23012", "metalness": 0.4, "roughness": 0.3 }
            }
          ]
        }
      ]
    }
  ]
}
```

To use user media, add entries such as these; the image and model paths are relative to the item
folder. The first object is an `image` layer for a scene's `layers` array; the second is a `glb`
object for a `scene3d` layer's `objects` array.

```json
{
  "kind": "image",
  "id": "photo",
  "src": "references/photo.png",
  "x": 540,
  "y": 960,
  "width": 640,
  "height": 640,
  "radius": 32,
  "fit": "cover"
}
```

```json
{
  "kind": "glb",
  "id": "toy",
  "src": "references/toy.glb",
  "clipName": "Spin",
  "clipSpeed": 1,
  "clipOffset": 0,
  "clipLoop": true,
  "normalizeHeight": 2
}
```
