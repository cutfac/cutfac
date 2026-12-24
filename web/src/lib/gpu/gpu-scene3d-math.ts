import { parseCssColor } from "./gpu-math";
import type { AutoFitTransform, Gpu3DCamera, ResolvedGpu3DCamera, Vec3 } from "./gpu-scene3d-types";

const defaultGlbColor = "#38bdf8";

const glbMagic = 0x46546c67;

const glbVersion = 2;

const jsonChunkType = 0x4e4f534a;

const binChunkType = 0x004e4942;

const floatComponent = 5126;

const unsignedShortComponent = 5123;

const vertexBufferTarget = 34962;

const indexBufferTarget = 34963;

interface CubeFace {
  readonly normal: Vec3;
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
}

const cubeFaces: readonly CubeFace[] = [
  {
    normal: [1, 0, 0],
    corners: [
      [0.5, -0.5, 0.5],
      [0.5, -0.5, -0.5],
      [0.5, 0.5, -0.5],
      [0.5, 0.5, 0.5],
    ],
  },
  {
    normal: [-1, 0, 0],
    corners: [
      [-0.5, -0.5, -0.5],
      [-0.5, -0.5, 0.5],
      [-0.5, 0.5, 0.5],
      [-0.5, 0.5, -0.5],
    ],
  },
  {
    normal: [0, 1, 0],
    corners: [
      [-0.5, 0.5, 0.5],
      [0.5, 0.5, 0.5],
      [0.5, 0.5, -0.5],
      [-0.5, 0.5, -0.5],
    ],
  },
  {
    normal: [0, -1, 0],
    corners: [
      [-0.5, -0.5, -0.5],
      [0.5, -0.5, -0.5],
      [0.5, -0.5, 0.5],
      [-0.5, -0.5, 0.5],
    ],
  },
  {
    normal: [0, 0, 1],
    corners: [
      [-0.5, -0.5, 0.5],
      [0.5, -0.5, 0.5],
      [0.5, 0.5, 0.5],
      [-0.5, 0.5, 0.5],
    ],
  },
  {
    normal: [0, 0, -1],
    corners: [
      [0.5, -0.5, -0.5],
      [-0.5, -0.5, -0.5],
      [-0.5, 0.5, -0.5],
      [0.5, 0.5, -0.5],
    ],
  },
];

const cubePositions: Vec3[] = [];

const cubeNormals: Vec3[] = [];

const cubeIndices: number[] = [];

for (const face of cubeFaces) {
  const first = cubePositions.length;
  cubePositions.push(...face.corners);
  cubeNormals.push(face.normal, face.normal, face.normal, face.normal);
  cubeIndices.push(first, first + 1, first + 2, first, first + 2, first + 3);
}

const keyframeTimes: readonly number[] = [0, 0.5, 1, 1.5, 2];

function spinQuaternion(time: number): readonly [number, number, number, number] {
  const halfAngle = (time * Math.PI) / 2;
  const y = Math.sin(halfAngle);
  const w = Math.cos(halfAngle);
  const length = Math.hypot(y, w);

  return [0, y / length, 0, w / length];
}

const rotations = keyframeTimes.map(spinQuaternion);

const translations: readonly Vec3[] = [
  [0, 0, 0],
  [0, 0.25, 0],
  [0, 0, 0],
  [0, 0.25, 0],
  [0, 0, 0],
];

const vertexCount = cubePositions.length;

const indexCount = cubeIndices.length;

const keyframeCount = keyframeTimes.length;

const positionOffset = 0;

const positionBytes = vertexCount * 3 * 4;

const normalOffset = positionOffset + positionBytes;

const normalBytes = vertexCount * 3 * 4;

const indexOffset = normalOffset + normalBytes;

const indexBytes = indexCount * 2;

const timeOffset = indexOffset + indexBytes;

const timeBytes = keyframeCount * 4;

const rotationOffset = timeOffset + timeBytes;

const rotationBytes = keyframeCount * 4 * 4;

const translationOffset = rotationOffset + rotationBytes;

const translationBytes = keyframeCount * 3 * 4;

const binaryByteLength = translationOffset + translationBytes;

export function orbitCameraPosition(
  target: Vec3,
  radius: number,
  azimuthDeg: number,
  elevationDeg: number,
): Vec3 {
  const distance = Math.max(1e-4, Number.isFinite(radius) ? radius : 1);
  const azimuth = ((Number.isFinite(azimuthDeg) ? azimuthDeg : 0) * Math.PI) / 180;

  const clampedElevation = Math.max(
    -89.9,
    Math.min(89.9, Number.isFinite(elevationDeg) ? elevationDeg : 0),
  );

  const elevation = (clampedElevation * Math.PI) / 180;
  const horizontal = Math.cos(elevation);

  return [
    target[0] + distance * horizontal * Math.sin(azimuth),
    target[1] + distance * Math.sin(elevation),
    target[2] + distance * horizontal * Math.cos(azimuth),
  ];
}

function sanitizeUp(up: Vec3 | undefined): Vec3 {
  if (up === undefined) return [0, 1, 0];
  const length = Math.hypot(up[0], up[1], up[2]);

  if (!(Number.isFinite(length) && length > 0)) return [0, 1, 0];

  return [up[0], up[1], up[2]];
}

function resolveNear(near: number | undefined): number {
  if (near === undefined || !Number.isFinite(near) || near <= 0) return 0.1;

  return Math.max(0.001, near);
}

function resolveFar(far: number | undefined, near: number): number {
  if (far === undefined || !Number.isFinite(far)) return Math.max(near + 0.1, 1000);

  return far > near ? far : near + 0.1;
}

export function resolveCamera(camera: Gpu3DCamera): ResolvedGpu3DCamera {
  const orbit = camera.orbit;
  const target = orbit === undefined ? camera.target : orbit.target;

  const position =
    orbit === undefined
      ? camera.position
      : orbitCameraPosition(orbit.target, orbit.radius, orbit.azimuthDeg, orbit.elevationDeg);

  const fov = Number.isFinite(camera.fov) ? Math.max(1, Math.min(175, camera.fov)) : 45;
  const near = resolveNear(camera.near);
  const far = resolveFar(camera.far, near);

  return { fov, position, target, up: sanitizeUp(camera.up), near, far };
}

function isScaleTuple(scale: Vec3 | number): scale is Vec3 {
  return Array.isArray(scale);
}

export function normalizeScale(scale?: Vec3 | number): Vec3 {
  if (scale === undefined) return [1, 1, 1];

  if (isScaleTuple(scale)) {
    const [x, y, z] = scale;

    return [Number.isFinite(x) ? x : 1, Number.isFinite(y) ? y : 1, Number.isFinite(z) ? z : 1];
  }

  const uniform = Number.isFinite(scale) ? scale : 1;

  return [uniform, uniform, uniform];
}

function hasOrderedBounds(boundsMin: Vec3, boundsMax: Vec3): boolean {
  return (
    boundsMin.every(Number.isFinite) &&
    boundsMax.every(Number.isFinite) &&
    boundsMax.every((value, axis) => value >= boundsMin[axis]!)
  );
}

export function computeAutoFitScale(
  boundsMin: Vec3,
  boundsMax: Vec3,
  targetHeight: number,
): AutoFitTransform {
  if (!hasOrderedBounds(boundsMin, boundsMax)) return { scale: 1, offset: [0, 0, 0] };

  const dx = boundsMax[0] - boundsMin[0];
  const dy = boundsMax[1] - boundsMin[1];
  const dz = boundsMax[2] - boundsMin[2];
  const target = Number.isFinite(targetHeight) && targetHeight > 0 ? targetHeight : 1;
  const span = Math.max(dx, dz);
  let scale = 1;

  if (dy > 1e-6) scale = target / dy;
  else if (span > 1e-6) scale = target / span;

  const centerX = (boundsMin[0] + boundsMax[0]) * 0.5;
  const centerZ = (boundsMin[2] + boundsMax[2]) * 0.5;

  return { scale, offset: [-centerX * scale, -boundsMin[1] * scale, -centerZ * scale] };
}

export function resolveClipTime(
  timeSeconds: number,
  durationSeconds: number,
  loop: boolean,
): number {
  if (!Number.isFinite(timeSeconds) || !Number.isFinite(durationSeconds) || durationSeconds <= 0)
    return 0;

  if (loop) {
    const remainder = timeSeconds % durationSeconds;
    const wrapped = remainder < 0 ? remainder + durationSeconds : remainder;

    return wrapped === 0 || wrapped >= durationSeconds ? 0 : wrapped;
  }

  const clamped = Math.min(durationSeconds, Math.max(0, timeSeconds));

  return clamped === 0 ? 0 : clamped;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function baseColorFactor(colorHex: string): readonly [number, number, number, number] {
  const [red, green, blue] = parseCssColor(colorHex);

  return [srgbToLinear(red), srgbToLinear(green), srgbToLinear(blue), 1];
}

function writeVec3(view: DataView, offset: number, value: Vec3): void {
  view.setFloat32(offset, value[0], true);
  view.setFloat32(offset + 4, value[1], true);
  view.setFloat32(offset + 8, value[2], true);
}

function writeVec4(
  view: DataView,
  offset: number,
  value: readonly [number, number, number, number],
): void {
  view.setFloat32(offset, value[0], true);
  view.setFloat32(offset + 4, value[1], true);
  view.setFloat32(offset + 8, value[2], true);
  view.setFloat32(offset + 12, value[3], true);
}

function buildCubeBuffer(): ArrayBuffer {
  const buffer = new ArrayBuffer(binaryByteLength);
  const view = new DataView(buffer);

  cubePositions.forEach((position, index) =>
    writeVec3(view, positionOffset + index * 12, position),
  );
  cubeNormals.forEach((normal, index) => writeVec3(view, normalOffset + index * 12, normal));
  cubeIndices.forEach((index, slot) => view.setUint16(indexOffset + slot * 2, index, true));
  keyframeTimes.forEach((time, index) => view.setFloat32(timeOffset + index * 4, time, true));
  rotations.forEach((rotation, index) => writeVec4(view, rotationOffset + index * 16, rotation));
  translations.forEach((translation, index) =>
    writeVec3(view, translationOffset + index * 12, translation),
  );

  return buffer;
}

function buildGlbDocument(baseColor: readonly [number, number, number, number]) {
  return {
    asset: { version: "2.0", generator: "cutfac-gpu-scene3d" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Cube", mesh: 0 }],
    meshes: [
      {
        name: "Cube",
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1 },
            indices: 2,
            material: 0,
            mode: 4,
          },
        ],
      },
    ],
    materials: [
      {
        name: "Cube",
        pbrMetallicRoughness: {
          baseColorFactor: baseColor,
          metallicFactor: 0,
          roughnessFactor: 0.5,
        },
      },
    ],
    animations: [
      {
        name: "spin_bob",
        samplers: [
          { input: 3, output: 4, interpolation: "LINEAR" },
          { input: 3, output: 5, interpolation: "LINEAR" },
        ],
        channels: [
          { sampler: 0, target: { node: 0, path: "rotation" } },
          { sampler: 1, target: { node: 0, path: "translation" } },
        ],
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: floatComponent,
        count: vertexCount,
        type: "VEC3",
        min: [-0.5, -0.5, -0.5],
        max: [0.5, 0.5, 0.5],
      },
      {
        bufferView: 1,
        componentType: floatComponent,
        count: vertexCount,
        type: "VEC3",
      },
      {
        bufferView: 2,
        componentType: unsignedShortComponent,
        count: indexCount,
        type: "SCALAR",
      },
      {
        bufferView: 3,
        componentType: floatComponent,
        count: keyframeCount,
        type: "SCALAR",
        min: [0],
        max: [2],
      },
      {
        bufferView: 4,
        componentType: floatComponent,
        count: keyframeCount,
        type: "VEC4",
      },
      {
        bufferView: 5,
        componentType: floatComponent,
        count: keyframeCount,
        type: "VEC3",
      },
    ],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: positionOffset,
        byteLength: positionBytes,
        target: vertexBufferTarget,
      },
      {
        buffer: 0,
        byteOffset: normalOffset,
        byteLength: normalBytes,
        target: vertexBufferTarget,
      },
      {
        buffer: 0,
        byteOffset: indexOffset,
        byteLength: indexBytes,
        target: indexBufferTarget,
      },
      { buffer: 0, byteOffset: timeOffset, byteLength: timeBytes },
      { buffer: 0, byteOffset: rotationOffset, byteLength: rotationBytes },
      { buffer: 0, byteOffset: translationOffset, byteLength: translationBytes },
    ],
    buffers: [{ byteLength: binaryByteLength }],
  };
}

function encodeGlb(jsonBytes: Uint8Array, binary: ArrayBuffer): Uint8Array {
  const jsonPadding = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonChunkLength = jsonBytes.byteLength + jsonPadding;
  const binPadding = (4 - (binary.byteLength % 4)) % 4;
  const binChunkLength = binary.byteLength + binPadding;
  const totalLength = 12 + 8 + jsonChunkLength + 8 + binChunkLength;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);
  let offset = 0;

  view.setUint32(offset, glbMagic, true);
  view.setUint32(offset + 4, glbVersion, true);
  view.setUint32(offset + 8, totalLength, true);
  offset += 12;
  view.setUint32(offset, jsonChunkLength, true);
  view.setUint32(offset + 4, jsonChunkType, true);
  offset += 8;
  out.set(jsonBytes, offset);
  out.fill(0x20, offset + jsonBytes.byteLength, offset + jsonChunkLength);
  offset += jsonChunkLength;
  view.setUint32(offset, binChunkLength, true);
  view.setUint32(offset + 4, binChunkType, true);
  offset += 8;
  out.set(new Uint8Array(binary), offset);

  return out;
}

export function buildMinimalTestGlb(colorHex?: string): Uint8Array {
  const binary = buildCubeBuffer();
  const document = buildGlbDocument(baseColorFactor(colorHex ?? defaultGlbColor));
  const jsonBytes = new TextEncoder().encode(JSON.stringify(document));

  return encodeGlb(jsonBytes, binary);
}
