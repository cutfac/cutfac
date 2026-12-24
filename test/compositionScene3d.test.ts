import { expect, test } from "bun:test";

import { placement, type Visual } from "../src/core/composition.ts";
import { evaluateScene3DLayer } from "../web/src/lib/composition-scene3d.ts";
import {
  GlbAssetCache,
  ModelBudget,
  createMaterial,
  updateMaterial,
} from "../web/src/lib/gpu/gpu-scene3d-assets.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";

const panel: Extract<Visual, { kind: "scene3d" }> = {
  kind: "scene3d",
  id: "turntable",
  x: 100,
  y: 100,
  width: 200,
  height: 200,
  easing: "easeIn",
  motion: { from: -10, until: 31 },
  camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
  objects: [
    {
      kind: "glb",
      id: "fast",
      src: "toy.glb",
      clipSpeed: 2,
      clipOffset: 0.5,
      scale: 2,
      toScale: [6, 2, 10],
    },
    { kind: "glb", id: "slow", src: "toy.glb", toPosition: [8, 4, 0], toRotation: [0, Math.PI, 0] },
  ],
};

const evaluate = (camera: typeof panel.camera) =>
  evaluateScene3DLayer(
    { ...panel, camera },
    placement(panel, 21),
    10,
    { num: 30000, den: 1001 },
    (src) => `${src}?v=2`,
  );

test("clipping preserves the uneased animation clock and eases object and camera motion", () => {
  const scene = evaluate({
    ...panel.camera,
    orbit: { radius: 4, target: [0, 0, 0], azimuthDeg: 0, elevationDeg: 10 },
    toOrbit: { radius: 8, target: [4, 0, 0], azimuthDeg: 360, elevationDeg: 30 },
  });

  expect(scene.camera.orbit).toEqual({
    radius: 5,
    target: [1, 0, 0],
    azimuthDeg: 90,
    elevationDeg: 15,
  });
  const [first, second] = scene.objects;

  if (first?.kind !== "glb" || second?.kind !== "glb") throw new Error("Missing models");
  expect(first.src).toBe("toy.glb?v=2");
  expect([first.id, second.id]).toEqual(["fast", "slow"]);
  expect(first.scale).toEqual([3, 2, 4]);
  expect(first.clipTime).toBeCloseTo(1.83466667);
  expect(second.clipTime).toBeCloseTo(0.66733333);
  expect(second.position).toEqual([2, 1, 0]);
  expect(second.rotation).toEqual([0, Math.PI / 4, 0]);

  const direct = evaluate({
    fov: 45,
    position: [2, 4, 6],
    toPosition: [6, 4, 2],
    target: [0, 1, 0],
    toTarget: [0, 1, 8],
  });

  expect(direct.camera.position).toEqual([3, 4, 5]);
  expect(direct.camera.target).toEqual([0, 1, 2]);
});

test("tone-mapping exposure passes through to the GPU spec and stays absent when unset", () => {
  const at = (layer: typeof panel) =>
    evaluateScene3DLayer(layer, placement(layer, 21), 10, { num: 30000, den: 1001 }, String);

  expect(at({ ...panel, toneMappingExposure: 1.7 }).toneMappingExposure).toBe(1.7);
  const unset = at(panel);
  expect(unset.toneMappingExposure).toBeUndefined();
  expect("toneMappingExposure" in unset).toBe(false);
});

test("spring overshoot preserves scale signs and positive orbit radii and lands on exact endpoints", () => {
  const orbit = { radius: 10, target: [0, 0, 0], azimuthDeg: 0, elevationDeg: 0 } as const;

  const layer: typeof panel = {
    ...panel,
    easing: "spring",
    motion: { from: 0, until: 21 },
    camera: { ...panel.camera, orbit, toOrbit: { ...orbit, radius: 0.1 } },
    objects: [
      { kind: "glb", id: "toy", src: "toy.glb", scale: [10, -10, -10], toScale: [0.1, -0.001, 1] },
    ],
  };

  const at = (frame: number) =>
    evaluateScene3DLayer(layer, placement(layer, 21), frame, { num: 30, den: 1 }, String);

  const peak = at(7);
  expect(peak.camera.orbit?.radius).toBeGreaterThan(0);
  const scale = peak.objects[0]?.scale;

  if (!Array.isArray(scale)) throw new Error("Expected scale vector");
  expect(scale[0]).toBeGreaterThan(0);
  expect(scale[1]).toBeLessThan(0);
  expect(scale[2]).toBeGreaterThan(1);
  const end = at(20);
  expect(end.camera.orbit?.radius).toBe(0.1);
  expect(end.objects[0]?.scale).toEqual([0.1, -0.001, 1]);
});

test("Three seeks the first clip after its endpoint and rejects missing clips and unpinned replacement bytes", async () => {
  const cache = new GlbAssetCache();
  const spec = { kind: "glb", id: "toy", data: buildMinimalTestGlb(), clipLoop: false } as const;

  const replacement = URL.createObjectURL(
    new Blob([
      '{"asset":{"version":"2.0"},"nodes":[{"name":"Replacement"}],"scenes":[{"nodes":[0]}]}',
    ]),
  );

  const bad = URL.createObjectURL(
    new Blob(['{"asset":{"version":"2.0"},"images":[{"uri":"untracked.png"}]}']),
  );

  try {
    for (const [clipTime, height] of [
      [0.5, 0.25],
      [2, 0],
      [0.5, 0.25],
    ] as const) {
      const group = await cache.sync({ ...spec, clipTime });
      expect(group.getObjectByName("Cube")?.position.y).toBe(height);
    }

    await expect(cache.sync({ ...spec, clipName: "missing", clipTime: 1 })).rejects.toThrow(
      "missing",
    );
    const updated = await cache.sync({ kind: "glb", id: "toy", src: replacement, clipTime: 1 });
    expect(updated.getObjectByName("Replacement")).toBeDefined();
    await expect(cache.sync({ kind: "glb", id: "toy", src: bad })).rejects.toThrow(
      "self-contained",
    );
    const prior = await cache.sync({ ...spec, clipTime: 0.5 });
    expect(prior.getObjectByName("Cube")?.position.y).toBe(0.25);
  } finally {
    cache.dispose();
    URL.revokeObjectURL(replacement);
    URL.revokeObjectURL(bad);
  }
});

test("live model reservations span layers and are returned on removal, failure and disposal", async () => {
  const budget = new ModelBudget();
  const front = new GlbAssetCache(budget);
  const back = new GlbAssetCache(budget);

  // Unreferenced by the scene so Three never materializes the declared 256 MiB.
  const data = new TextEncoder().encode(`{
    "asset":{"version":"2.0"},"scenes":[{}],
    "accessors":[{"count":16777216,"componentType":5126,"type":"VEC4"}]
  }`);

  const spec = { kind: "glb", id: "toy", data } as const;

  try {
    await front.sync(spec);
    await expect(back.sync(spec)).rejects.toThrow("shared 512 MiB");
    front.retain([]);
    await expect(back.sync({ ...spec, clipName: "missing" })).rejects.toThrow("missing");
    await front.sync(spec);
    front.dispose();
    await expect(back.sync(spec)).resolves.toBeDefined();
  } finally {
    front.dispose();
    back.dispose();
  }
});

test("a reused primitive resets removed color and transparency overrides", () => {
  const material = createMaterial({ color: "#ff0000", opacity: 0.5, wireframe: true });
  updateMaterial(material);
  expect(material.color.getHexString()).toBe("ffffff");
  expect(material.transparent).toBe(false);
  expect(material.wireframe).toBe(false);
  expect(material.opacity).toBe(1);
  material.dispose();
});
