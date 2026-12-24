import { Schema } from "effect";

import { color, integer, localFile, name, panel, unit } from "./compositionFields.ts";
import { describe } from "./schemaFields.ts";

const finite = Schema.Finite;

const between = (minimum: number, maximum: number) =>
  finite.check(Schema.isBetween({ minimum, maximum }));

const coordinate = between(-16_384, 16_384);

const vec3 = Schema.Tuple([coordinate, coordinate, coordinate]);

const rotationComponent = between(-3600, 3600);

const rotationVector = Schema.Tuple([rotationComponent, rotationComponent, rotationComponent]);

const scaleComponent = Schema.Union([between(0.001, 1000), between(-1000, -0.001)]);

const scaleVector = Schema.Tuple([scaleComponent, scaleComponent, scaleComponent]);

const scaleSchema = Schema.Union([scaleComponent, scaleVector]);

const Mesh = Schema.Struct({
  color: Schema.optionalKey(color),
  metalness: Schema.optionalKey(unit),
  roughness: Schema.optionalKey(unit),
  emissive: Schema.optionalKey(color),
  emissiveIntensity: Schema.optionalKey(between(0, 100)),
  opacity: Schema.optionalKey(unit),
  wireframe: Schema.optionalKey(Schema.Boolean),
});

const transformFields = {
  position: Schema.optionalKey(vec3),
  rotation: Schema.optionalKey(rotationVector),
  scale: Schema.optionalKey(scaleSchema),
  visible: Schema.optionalKey(Schema.Boolean),
  toPosition: Schema.optionalKey(vec3),
  toRotation: Schema.optionalKey(rotationVector),
  toScale: Schema.optionalKey(scaleSchema),
};

const Primitive = Schema.Struct({
  kind: Schema.Literal("primitive"),
  id: name,
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- shared scene3d contract field
  shape: Schema.Literals(["box", "sphere", "cylinder", "torus", "plane"]),
  size: Schema.optionalKey(
    Schema.Tuple([between(0.001, 1000), between(0.001, 1000), between(0.001, 1000)]),
  ),
  material: Schema.optionalKey(Mesh),
  castShadow: Schema.optionalKey(Schema.Boolean),
  receiveShadow: Schema.optionalKey(Schema.Boolean),
  ...transformFields,
});

const modelFile = localFile
  .check(Schema.isPattern(/\.(glb|gltf)$/iu))
  .annotate(
    describe(
      "Self-contained GLB or glTF model file, local path ending in .glb or .gltf (case-insensitive)",
    ),
  );

const Glb = Schema.Struct({
  kind: Schema.Literal("glb"),
  id: name,
  src: modelFile,
  clipName: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(256))),
  clipSpeed: Schema.optionalKey(between(-16, 16)),
  clipOffset: Schema.optionalKey(between(-3600, 3600).annotate(describe("Clip offset in seconds"))),
  clipLoop: Schema.optionalKey(Schema.Boolean),
  normalizeHeight: Schema.optionalKey(between(0.001, 1000)),
  castShadow: Schema.optionalKey(Schema.Boolean),
  receiveShadow: Schema.optionalKey(Schema.Boolean),
  ...transformFields,
});

export const Scene3DObject = Schema.Union([Primitive, Glb]);

const objects = Schema.Array(Scene3DObject).check(
  Schema.isMaxLength(32),
  Schema.makeFilter((items) => {
    const ids = new Set<string>();

    for (const item of items) {
      if (ids.has(item.id)) return `Duplicate 3D object ${item.id}`;
      ids.add(item.id);
    }

    return true;
  }),
);

const intensity = between(0, 100);

const target = Schema.optionalKey(vec3);

const castShadow = Schema.optionalKey(Schema.Boolean);

const distance = Schema.optionalKey(between(0, 100_000));

const decay = Schema.optionalKey(between(0, 10));

const AmbientLight = Schema.Struct({
  kind: Schema.Literal("ambient"),
  color: Schema.optionalKey(color),
  intensity: Schema.optionalKey(intensity),
});

const HemisphereLight = Schema.Struct({
  kind: Schema.Literal("hemisphere"),
  skyColor: Schema.optionalKey(color),
  groundColor: Schema.optionalKey(color),
  intensity: Schema.optionalKey(intensity),
  position: Schema.optionalKey(vec3),
});

const DirectionalLight = Schema.Struct({
  kind: Schema.Literal("directional"),
  color: Schema.optionalKey(color),
  intensity: Schema.optionalKey(intensity),
  position: vec3,
  target,
  castShadow,
  shadowMapSize: Schema.optionalKey(integer(64, 4096)),
  shadowBounds: Schema.optionalKey(between(0.01, 1000)),
  shadowBias: Schema.optionalKey(between(-1, 1)),
});

const PointLight = Schema.Struct({
  kind: Schema.Literal("point"),
  color: Schema.optionalKey(color),
  intensity: Schema.optionalKey(intensity),
  position: vec3,
  distance,
  decay,
  castShadow,
});

const SpotLight = Schema.Struct({
  kind: Schema.Literal("spot"),
  color: Schema.optionalKey(color),
  intensity: Schema.optionalKey(intensity),
  position: vec3,
  target,
  angle: Schema.optionalKey(between(0.001, Math.PI / 2)),
  penumbra: Schema.optionalKey(unit),
  distance,
  decay,
  castShadow,
});

export const Scene3DLight = Schema.Union([
  AmbientLight,
  HemisphereLight,
  DirectionalLight,
  PointLight,
  SpotLight,
]);

const lights = Schema.Array(Scene3DLight).check(Schema.isMaxLength(8));

const orbit = Schema.Struct({
  target: vec3,
  radius: between(0.001, 100_000),
  azimuthDeg: between(-3600, 3600),
  elevationDeg: between(-89.9, 89.9),
});

type Orbit = typeof orbit.Type;

type Vec = typeof vec3.Type;

function orbitPosition(item: Orbit): Vec {
  const [x, y, z] = item.target;
  const azimuth = (item.azimuthDeg * Math.PI) / 180;
  const elevation = (item.elevationDeg * Math.PI) / 180;
  const horizontal = Math.cos(elevation);

  return [
    x + item.radius * horizontal * Math.sin(azimuth),
    y + item.radius * Math.sin(elevation),
    z + item.radius * horizontal * Math.cos(azimuth),
  ];
}

function poseProblem(position: Vec, aim: Vec, up: Vec): string | undefined {
  const viewX = aim[0] - position[0];
  const viewY = aim[1] - position[1];
  const viewZ = aim[2] - position[2];
  const viewLength = Math.hypot(viewX, viewY, viewZ);

  if (!(viewLength > 1e-6)) return "Camera position and target must differ";

  const [upX, upY, upZ] = up;
  const upLength = Math.hypot(upX, upY, upZ);

  if (!(upLength > 1e-6)) return "Camera up must be non-zero";

  const crossX = viewY * upZ - viewZ * upY;
  const crossY = viewZ * upX - viewX * upZ;
  const crossZ = viewX * upY - viewY * upX;

  if (!(Math.hypot(crossX, crossY, crossZ) > 1e-6 * viewLength * upLength))
    return "Camera up must not align with the view";
}

const camera = Schema.Struct({
  fov: between(1, 175),
  position: vec3,
  target: vec3,
  up: Schema.optionalKey(vec3),
  near: Schema.optionalKey(between(0.001, 100_000)),
  far: Schema.optionalKey(between(0.001, 100_000)),
  orbit: Schema.optionalKey(orbit),
  toOrbit: Schema.optionalKey(orbit),
  toPosition: Schema.optionalKey(vec3),
  toTarget: Schema.optionalKey(vec3),
}).check(
  Schema.makeFilter((item) => {
    if (item.toOrbit !== undefined && item.orbit === undefined)
      return "Camera toOrbit requires orbit";

    if (item.orbit !== undefined && (item.toPosition !== undefined || item.toTarget !== undefined))
      return "Camera orbit cannot combine with toPosition or toTarget";

    const near = item.near ?? 0.1;

    if (item.far !== undefined && item.far <= near) return "Camera far must exceed near";

    const up: Vec = item.up ?? [0, 1, 0];

    const initial =
      item.orbit === undefined
        ? poseProblem(item.position, item.target, up)
        : poseProblem(orbitPosition(item.orbit), item.orbit.target, up);

    if (initial !== undefined) return initial;

    const final =
      item.orbit === undefined
        ? poseProblem(item.toPosition ?? item.position, item.toTarget ?? item.target, up)
        : poseProblem(
            orbitPosition(item.toOrbit ?? item.orbit),
            (item.toOrbit ?? item.orbit).target,
            up,
          );

    return final ?? true;
  }),
);

export const Scene3D = Schema.Struct({
  ...panel,
  kind: Schema.Literal("scene3d"),
  background: Schema.optionalKey(Schema.Union([Schema.Literal("transparent"), color])),
  environment: Schema.optionalKey(Schema.Literals(["studio", "none"])),
  toneMappingExposure: Schema.optionalKey(between(0.1, 4)),
  camera,
  lights: Schema.optionalKey(lights),
  objects,
});

export type Scene3D = typeof Scene3D.Type;

export function scene3dCapacity(layers: readonly Scene3D[]): true | string {
  const active = layers.filter((layer) => layer.opacity !== 0);

  if (active.length > 8) return "Use at most 8 visible 3D layers at once";

  const pixels = active.reduce((sum, layer) => sum + layer.width * layer.height, 0);

  if (pixels > 4096 * 4096) return "Visible 3D layers exceed 16 megapixels";

  const models = active.reduce(
    (sum, layer) => sum + layer.objects.filter((object) => object.kind === "glb").length,
    0,
  );

  if (models > 32) return "Use at most 32 visible GLB objects at once";

  return true;
}
