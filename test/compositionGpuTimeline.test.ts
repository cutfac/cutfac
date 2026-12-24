import { expect, test } from "bun:test";

import { Effect, Option, Result } from "effect";

import { applyClipCommand } from "../src/core/clipCommands.ts";
import { focusLayer, followLayer, layersIn } from "../src/core/clipRegions.ts";
import {
  changedRanges,
  layerTransform,
  placement,
  progressAt,
  usesGpuFeatures,
  type Composition,
  type Scene,
  type Visual,
} from "../src/core/composition.ts";
import { patchScenes } from "../src/core/compositionPatch.ts";
import { mergeVariant } from "../src/core/variantMerge.ts";
import { it } from "./effect.ts";

const box = {
  id: "badge",
  kind: "box",
  x: 50,
  y: 50,
  width: 40,
  height: 20,
  color: "#123456",
} as const;

const camera = { fov: 45, position: [0, 0, 5], target: [0, 0, 0] } as const;

function film(layer: Visual, look: Partial<Scene> = {}): Composition {
  return {
    version: 1,
    output: "out.mp4",
    width: 100,
    height: 100,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "shot", frames: 61, background: "#000000", layers: [layer], ...look }],
  };
}

test("spring settles exactly, overshoots translation without inverting a shrinking panel", () => {
  const layer = { ...box, easing: "spring", toX: 150, toScaleX: 0.01, toRotation: 90 } as const;
  const span = placement(layer, 61);
  const at = (frame: number) => layerTransform(layer, span, frame, 100);
  expect(progressAt(layer, span, 0)).toBe(0);
  expect(progressAt(layer, span, 60)).toBe(1);
  const path = Array.from({ length: 61 }, (_, i) => at(i));
  expect(Math.max(...path.map((p) => p.x))).toBeGreaterThan(130);
  expect(Math.min(...path.map((p) => p.scaleX))).toBeGreaterThanOrEqual(0.01);
  expect(at(60).scaleX).toBe(0.01);
  expect(at(60)).toMatchObject({ x: 130, y: 40, rotation: Math.PI / 2, anchorX: 0.5, opacity: 1 });
});

test("an isolated move retains the original to-only transform outside its range", () => {
  const original = film({ ...box, toScaleY: 3 });
  const range = { from: 20, until: 40 };

  const moved = Result.getOrThrow(
    applyClipCommand(original, {
      kind: "move",
      sceneId: "shot",
      layerId: box.id,
      dx: 1,
      dy: 0,
      range,
    }),
  );

  expect(changedRanges(original, moved)).toEqual([range]);
  const tail = moved.scenes[0]!.layers[2]!;
  expect(layerTransform(tail, placement(tail, 61), 45, 100).scaleY).toBe(2.5);
});

test("a marked region follows an off-center rotating panel and misses empty corners", () => {
  const region = { x: 0.31, y: 0.41, w: 0.05, h: 0.1, at: 0 };
  const anchor = Option.getOrThrow(focusLayer(film(box), region, 0));
  const rotated = film({ ...box, rotation: 90, anchorX: 0, anchorY: 0, scaleX: 2 });
  const projected = Option.getOrThrow(followLayer(rotated, anchor, 0));
  expect(projected.x).toBeCloseTo(0.19);
  expect(projected.y).toBeCloseTo(0.42);
  expect(projected.h).toBeCloseTo(0.1);
  expect(layersIn(film({ ...box, rotation: 45 }), { ...region, y: 0.64 }, 0)).toHaveLength(0);
  const tilted = film({ ...box, rotation: 45, scaleX: 1.5 });
  const mark = { ...region, x: 0.45, y: 0.47 };
  const local = Option.getOrThrow(focusLayer(tilted, mark, 0));
  const same = Option.getOrThrow(followLayer(tilted, local, 0));
  expect(same.w).toBeCloseTo(mark.w);
  expect(same.h).toBeCloseTo(mark.h);
});

test("GPU dispatch includes transforms without start values or visible translation", () => {
  expect(usesGpuFeatures(film(box))).toBe(false);

  for (const extra of [
    { anchorX: 0 },
    { toRotation: 45 },
    { toScaleY: 2 },
    { easing: "spring" },
  ] as const)
    expect(usesGpuFeatures(film({ ...box, ...extra }))).toBe(true);
});

test("an implicit model clip keeps its clock through a fractional retime and another split", () => {
  const original = film({
    id: "model",
    kind: "scene3d",
    camera,
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    objects: [{ id: "walker", kind: "glb", src: "walk.glb" }],
  });

  const faster = Result.getOrThrow(
    applyClipCommand(original, {
      kind: "speed",
      rate: 2,
      range: { from: 11, until: 51 },
    }),
  );

  const split = Result.getOrThrow(applyClipCommand(faster, { kind: "split", at: 14 }));
  expect(changedRanges(faster, split)).toEqual([]);
  const scene = split.scenes[2]!;
  const layer = scene.layers[0]!;

  if (layer.kind !== "scene3d") throw new Error("Missing 3D panel");
  const object = layer.objects[0]!;

  if (object.kind !== "glb") throw new Error("Missing model");
  const origin = placement(layer, scene.frames).origin;

  const time = (frame: number) =>
    ((frame - origin) / 30) * (object.clipSpeed ?? 1) + (object.clipOffset ?? 0);

  expect(time(0)).toBeCloseTo(17 / 30);
  expect(time(1)).toBeCloseTo(19 / 30);
});

test("trimming the start cannot silently accelerate a camera or object in the retained frames", () => {
  const panel = {
    id: "panel",
    kind: "scene3d",
    camera,
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- 3D primitive wire field
    objects: [{ id: "ball", kind: "primitive", shape: "sphere" }],
  } as const;

  for (const layer of [
    { ...panel, camera: { ...camera, toTarget: [1, 0, 0] } },
    { ...panel, objects: [{ ...panel.objects[0], toScale: 3 }] },
  ] as const) {
    const original = film(layer);
    const shortened = film({ ...layer, from: 15 });
    expect(changedRanges(original, shortened)).toEqual([{ from: 0, until: 61 }]);

    const trimmed = Result.getOrThrow(
      applyClipCommand(original, { kind: "trim", range: { from: 15, until: 46 } }),
    );

    const retained = trimmed.scenes[0]!.layers[0]!;
    expect(progressAt(retained, placement(retained, 31), 0)).toBeCloseTo(0.25);
  }
});

test("taking a variant's new grade retains an independent move and removes the old blur", () => {
  const base = film(box, { blur: { radius: 2 } });
  const current = film({ ...box, x: 61 }, { blur: { radius: 2 } });
  const variant = film(box, { grade: { exposure: 1 } });
  const range = { from: 0, until: 61 };
  const merged = Result.getOrThrow(mergeVariant({ base, current, variant, range }));
  expect(merged.film.scenes[0]).toEqual({
    ...variant.scenes[0]!,
    layers: current.scenes[0]!.layers,
  });
  expect(merged.changes).toEqual([range]);
});

it.effect("a partial patch cannot change the entire shot's blur", () =>
  Effect.gen(function* () {
    const original = film(box);
    const updated = film(box, { blur: { radius: 2 } });

    const result = yield* Effect.result(
      patchScenes(original, {
        range: { from: 2, until: 30 },
        scenes: updated.scenes,
      }),
    );

    expect(Result.isFailure(result)).toBe(true);
    expect(usesGpuFeatures(updated)).toBe(true);
  }),
);
