import { expect, test } from "bun:test";

import { Option, Schema } from "effect";

import { CompositionJson } from "../src/core/composition.ts";

const read = (value: Schema.Json) => Schema.decodeOption(CompositionJson)(JSON.stringify(value));

const accepts = (value: Schema.Json) => Option.isSome(read(value));

const film = (
  layers: readonly Schema.Json[],
  scene: Schema.JsonObject = {},
): Schema.JsonObject => ({
  version: 1,
  output: "compiled.mp4",
  width: 1080,
  height: 1920,
  fps: { num: 30, den: 1 },
  scenes: [{ id: "shot", frames: 60, background: "#101010", ...scene, layers }],
});

const caption = {
  id: "title",
  kind: "text",
  x: 540,
  y: 960,
  text: "Hello",
  size: 48,
  color: "#ffffff",
};

const box = {
  id: "panel",
  kind: "box",
  x: 540,
  y: 960,
  width: 400,
  height: 240,
  color: "#ff5500",
};

const image = {
  id: "photo",
  kind: "image",
  x: 540,
  y: 960,
  width: 600,
  height: 400,
  src: "photo.png",
};

const camera = {
  fov: 42,
  position: [0, 2, 5],
  target: [0, 0.5, 0],
};

const model = {
  id: "hero",
  kind: "glb",
  src: "models/hero.glb",
  position: [-1, 0, 0],
  rotation: [0, Math.PI / 2, 0],
  scale: 1.5,
  toPosition: [1, 0, 0],
  toRotation: [0, Math.PI, 0],
  toScale: [2, 2, 2],
  clipName: "spin",
  clipSpeed: 2,
  clipOffset: 0.5,
  clipLoop: true,
  normalizeHeight: 1.5,
  castShadow: true,
  receiveShadow: true,
};

const primitive = {
  id: "pedestal",
  kind: "primitive",
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- shared scene3d contract field
  shape: "cylinder",
  size: [4, 0.2, 4],
  position: [0, -0.1, 0],
  material: {
    color: "#334155",
    metalness: 0.2,
    roughness: 0.7,
    emissive: "#000000",
    emissiveIntensity: 0.5,
    opacity: 0.9,
    wireframe: false,
  },
  receiveShadow: true,
};

const orbit = { target: [0, 0.5, 0], radius: 4, azimuthDeg: 20, elevationDeg: 15 };

const scene3d = {
  id: "stage",
  kind: "scene3d",
  x: 540,
  y: 960,
  width: 640,
  height: 480,
  from: 2,
  until: 50,
  toX: 600,
  toY: 1000,
  opacity: 0.9,
  scaleX: 0.5,
  scaleY: 1.2,
  toScaleX: 1.5,
  toScaleY: 0.8,
  rotation: -15,
  toRotation: 30,
  anchorX: 0.25,
  anchorY: 0.75,
  easing: "spring",
  background: "transparent",
  environment: "studio",
  toneMappingExposure: 1.7,
  camera: {
    ...camera,
    up: [0, 1, 0],
    near: 0.1,
    far: 500,
    orbit,
    toOrbit: { ...orbit, radius: 6, azimuthDeg: 200, elevationDeg: 30 },
  },
  lights: [
    { kind: "ambient", color: "#ffffff", intensity: 0.35 },
    {
      kind: "hemisphere",
      skyColor: "#e0f2fe",
      groundColor: "#1e293b",
      intensity: 0.55,
      position: [0, 5, 0],
    },
    {
      kind: "directional",
      color: "#fff7ed",
      intensity: 2.5,
      position: [4, 7, 5],
      target: [0, 0.5, 0],
      castShadow: true,
      shadowMapSize: 1024,
      shadowBounds: 5,
      shadowBias: -0.001,
    },
    {
      kind: "point",
      color: "#38bdf8",
      intensity: 1.8,
      position: [-3, 2, -2],
      distance: 14,
      decay: 2,
      castShadow: false,
    },
    {
      kind: "spot",
      color: "#ffffff",
      intensity: 2,
      position: [0, 6, 2],
      target: [0, 0, 0],
      angle: Math.PI / 6,
      penumbra: 0.25,
      distance: 20,
      decay: 1.5,
      castShadow: true,
    },
  ],
  objects: [primitive, model],
};

const { lights: _lights, ...withoutLights } = scene3d;

const stagePanel = (id: string, extra: Schema.JsonObject = {}): Schema.JsonObject => ({
  id,
  kind: "scene3d",
  x: 540,
  y: 960,
  width: 100,
  height: 100,
  camera,
  objects: [primitive],
  ...extra,
});

const stagePanels = (prefix: string, count: number, extra: Schema.JsonObject = {}) =>
  Array.from({ length: count }, (_, index) => stagePanel(`${prefix}${index}`, extra));

const glbModels = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    kind: "glb",
    src: "model.glb",
  }));

test("a v1 film saved before GPU effects decodes and re-encodes without new keys", () => {
  const legacy = film([caption, box, image]);
  const decoded = Option.getOrThrow(read(legacy));
  const encoded = Schema.encodeSync(CompositionJson)(decoded);

  expect(JSON.parse(encoded)).toEqual(legacy);
  expect(Option.getOrThrow(Schema.decodeOption(CompositionJson)(encoded))).toEqual(decoded);
});

test("GPU looks, 2D effects and 3D layers persist through CompositionJson", () => {
  const styled = {
    ...box,
    id: "styled-panel",
    radius: 24,
    gradient: { to: "#0055ff", angle: 90 },
    border: { color: "#ffffff", width: 4 },
    shadow: { color: "#000000", blur: 12, offsetX: 3, offsetY: -5, opacity: 0.4 },
    scaleX: 0.01,
    toScaleX: 4,
    anchorX: 0,
    anchorY: 1,
    easing: "spring",
  };

  const transformedCaption = {
    ...caption,
    id: "moving-title",
    scaleY: 2,
    toScaleY: 0.5,
    rotation: 45,
    toRotation: 360,
    anchorX: 1,
    anchorY: 0,
  };

  const fittedImage = { ...image, id: "rounded-photo", radius: 32, fit: "contain" };

  const directCamera = {
    ...withoutLights,
    id: "director",
    camera: {
      fov: 60,
      position: [0, 0, 6],
      target: [0, 1, 0],
      toPosition: [3, 0, 4],
      toTarget: [0, 2, 0],
    },
    objects: [model],
  };

  const target = film([transformedCaption, styled, fittedImage, scene3d, directCamera], {
    grade: {
      exposure: -0.5,
      contrast: 1.2,
      saturation: 0.8,
      temperature: 0.1,
      tint: -0.2,
      vignette: 0.3,
    },
    blur: { radius: 16 },
  });

  const decoded = Option.getOrThrow(read(target));
  const encoded = Schema.encodeSync(CompositionJson)(decoded);

  expect(JSON.parse(encoded)).toEqual(target);
  expect(Option.getOrThrow(Schema.decodeOption(CompositionJson)(encoded))).toEqual(decoded);
});

test("scene and 2D effect values outside their documented ranges are rejected", () => {
  const cases: readonly (readonly [string, Schema.Json])[] = [
    ["grade exposure", film([], { grade: { exposure: 4.1 } })],
    ["grade contrast", film([], { grade: { contrast: -0.1 } })],
    ["blur radius", film([], { blur: { radius: 65 } })],
    ["layer scale", film([{ ...box, scaleX: 0.009 }])],
    ["layer rotation", film([{ ...caption, toRotation: 3601 }])],
    ["box radius", film([{ ...box, radius: 2049 }])],
    ["gradient color", film([{ ...box, gradient: { to: "blue" } }])],
    ["border width", film([{ ...box, border: { color: "#ffffff", width: 129 } }])],
    ["shadow opacity", film([{ ...box, shadow: { color: "#000000", blur: 4, opacity: 1.1 } }])],
    ["image fit", film([{ ...image, fit: "fill" }])],
    [
      "scene3d tone mapping exposure below range",
      film([{ ...scene3d, toneMappingExposure: 0.09 }]),
    ],
    ["scene3d tone mapping exposure above range", film([{ ...scene3d, toneMappingExposure: 4.1 }])],
  ];

  for (const [name, value] of cases) expect([name, accepts(value)]).toEqual([name, false]);
});

test("scene3d keeps only the canonical tone-mapping exposure key", () => {
  const decoded = Option.getOrThrow(read(film([{ ...scene3d, exposure: 1.2 }])));
  const layer = decoded.scenes[0]?.layers[0];

  expect(layer?.kind).toBe("scene3d");

  if (layer?.kind !== "scene3d") return;

  expect(layer.toneMappingExposure).toBe(1.7);
  expect("exposure" in layer).toBe(false);
});

test("scene3d cameras reject ambiguous or invalid setups", () => {
  const panel = { ...scene3d, camera: { ...camera, ...scene3d.camera } };

  expect(accepts(film([panel]))).toBe(true);

  const invalid: readonly (readonly [string, Schema.JsonObject])[] = [
    ["toOrbit without orbit", { ...camera, toOrbit: orbit }],
    ["orbit with toPosition", { ...camera, orbit, toPosition: [2, 2, 2] }],
    ["orbit with toTarget", { ...camera, orbit, toTarget: [0, 1, 0] }],
    ["orbit elevation pole", { ...camera, orbit: { ...orbit, elevationDeg: 90 } }],
    ["orbit zero radius", { ...camera, orbit: { ...orbit, radius: 0 } }],
    ["camera position equals target", { ...camera, position: [1, 1, 1], target: [1, 1, 1] }],
    ["zero up vector", { ...camera, up: [0, 0, 0] }],
    ["up along the view", { ...camera, up: [0, 0.3, 1] }],
    ["toPosition equals target", { ...camera, toPosition: camera.target }],
    ["toTarget equals final position", { ...camera, toPosition: [1, 1, 1], toTarget: [1, 1, 1] }],
    [
      "up aligns with final view",
      { ...camera, up: [0, 1, 0], toPosition: [0, 5, 0], toTarget: [0, 0, 0] },
    ],
    [
      "toOrbit up aligns with final view",
      {
        position: [0, 0, 5],
        target: [0, 0, 0],
        up: [1, 0, 0],
        orbit: { target: [0, 0, 0], radius: 4, azimuthDeg: 0, elevationDeg: 0 },
        toOrbit: { target: [0, 0, 0], radius: 4, azimuthDeg: 90, elevationDeg: 0 },
      },
    ],
    ["far not past near", { ...camera, near: 5, far: 5 }],
  ];

  for (const [name, value] of invalid)
    expect([name, accepts(film([{ ...panel, camera: value }]))]).toEqual([name, false]);
});

test("scene3d objects require unique stable ids, local model files and bounded counts", () => {
  const panel = scene3d;

  const invalid: readonly (readonly [string, Schema.JsonObject])[] = [
    ["duplicate object id", { ...panel, objects: [primitive, { ...model, id: "pedestal" }] }],
    ["object id missing", { ...panel, objects: [{ kind: "glb", src: "hero.glb" }] }],
    ["object id pattern", { ...panel, objects: [{ ...model, id: "bad/id" }] }],
    ["glb extension", { ...panel, objects: [{ ...model, src: "hero.png" }] }],
    ["glb traversal", { ...panel, objects: [{ ...model, src: "../hero.glb" }] }],
    ["glb clip offset", { ...panel, objects: [{ ...model, clipOffset: 3601 }] }],
    [
      "primitive shape",
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- shared scene3d contract field
      { ...panel, objects: [{ ...primitive, shape: "cone" }] },
    ],
    ["primitive material", { ...panel, objects: [{ ...primitive, material: { metalness: 1.1 } }] }],
    ["transform scale", { ...panel, objects: [{ ...model, scale: 0 }] }],
    ["object rotation", { ...panel, objects: [{ ...model, rotation: [0, 3601, 0] }] }],
    [
      "too many objects",
      { ...panel, objects: Array.from({ length: 33 }, (_, i) => ({ ...primitive, id: `p${i}` })) },
    ],
    [
      "too many lights",
      { ...panel, lights: Array.from({ length: 9 }, () => ({ kind: "ambient" })) },
    ],
    [
      "light range",
      { ...panel, lights: [{ kind: "directional", position: [0, 1, 0], shadowMapSize: 1 }] },
    ],
    ["light position", { ...panel, lights: [{ kind: "point", position: [0, 20_000, 0] }] }],
  ];

  expect(
    accepts(
      film([
        {
          ...panel,
          objects: Array.from({ length: 32 }, (_, i) => ({ ...primitive, id: `p${i}` })),
          lights: Array.from({ length: 8 }, () => ({ kind: "ambient" })),
        },
      ]),
    ),
  ).toBe(true);

  for (const [name, value] of invalid)
    expect([name, accepts(film([value]))]).toEqual([name, false]);
});

test("overlapping 3D panels obey the renderer caps while consecutive and disjoint panels stay legal", () => {
  const huge = { width: 4096, height: 4096 };

  expect(accepts(film(stagePanels("a", 8)))).toBe(true);
  expect(accepts(film(stagePanels("a", 9)))).toBe(false);
  expect(
    accepts(
      film([
        ...stagePanels("a", 8, { from: 0, until: 30 }),
        ...stagePanels("b", 8, { from: 30, until: 60 }),
      ]),
    ),
  ).toBe(true);
  expect(
    accepts(
      film([
        ...stagePanels("a", 8, { from: 0, until: 10 }),
        ...stagePanels("b", 8, { from: 20, until: 30 }),
      ]),
    ),
  ).toBe(true);
  expect(accepts(film([stagePanel("a", huge)]))).toBe(true);
  expect(accepts(film(stagePanels("a", 2, huge)))).toBe(false);
  expect(
    accepts(
      film([
        stagePanel("a", { objects: glbModels(16) }),
        stagePanel("b", { objects: glbModels(16) }),
      ]),
    ),
  ).toBe(true);
  expect(
    accepts(
      film([
        stagePanel("a", { objects: glbModels(17) }),
        stagePanel("b", { objects: glbModels(16) }),
      ]),
    ),
  ).toBe(false);
  expect(accepts(film([...stagePanels("a", 8), stagePanel("hidden", { opacity: 0 })]))).toBe(true);
});
