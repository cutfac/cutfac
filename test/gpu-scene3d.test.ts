import { describe, expect, test } from "bun:test";

import {
  buildMinimalTestGlb,
  computeAutoFitScale,
  normalizeScale,
  orbitCameraPosition,
  resolveCamera,
  resolveClipTime,
} from "../web/src/lib/gpu/index.ts";
import type { Vec3 } from "../web/src/lib/gpu/index.ts";

const closeTo = (actual: number, expected: number) => expect(actual).toBeCloseTo(expected, 10);

const expectVec = (actual: Vec3, expected: Vec3) => {
  for (const [index, value] of expected.entries()) closeTo(actual[index]!, value);
};

const expectFloatVec = (actual: readonly number[], expected: readonly number[]) => {
  expect(actual.length).toBe(expected.length);

  for (const [index, value] of expected.entries()) expect(actual[index]!).toBeCloseTo(value, 5);
};

interface GlbAccessor {
  readonly bufferView: number;
  readonly byteOffset?: number;
  readonly componentType: number;
  readonly count: number;
  readonly type: string;
  readonly min?: readonly number[];
  readonly max?: readonly number[];
}

interface GlbBufferView {
  readonly buffer: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly byteStride?: number;
}

interface GlbDocument {
  readonly asset: { readonly version: string };
  readonly accessors: readonly GlbAccessor[];
  readonly bufferViews: readonly GlbBufferView[];
  readonly buffers: readonly { readonly byteLength: number }[];
  readonly nodes: readonly { readonly mesh?: number }[];
  readonly meshes: readonly {
    readonly primitives: readonly {
      readonly attributes: { readonly POSITION: number; readonly NORMAL: number };
      readonly indices: number;
    }[];
  }[];
  readonly materials: readonly {
    readonly pbrMetallicRoughness: { readonly baseColorFactor: readonly number[] };
  }[];
  readonly animations: readonly {
    readonly name: string;
    readonly samplers: readonly {
      readonly input: number;
      readonly output: number;
      readonly interpolation?: string;
    }[];
    readonly channels: readonly {
      readonly sampler: number;
      readonly target: { readonly node: number; readonly path: string };
    }[];
  }[];
}

const decodeGlb = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const binHeaderOffset = 20 + jsonLength;
  const binLength = view.getUint32(binHeaderOffset, true);
  const binStart = binHeaderOffset + 8;
  const jsonChunk = new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength));
  const document: GlbDocument = JSON.parse(jsonChunk);
  const binary = bytes.subarray(binStart, binStart + binLength);

  return {
    magic: view.getUint32(0, true),
    version: view.getUint32(4, true),
    totalLength: view.getUint32(8, true),
    jsonLength,
    jsonType: view.getUint32(16, true),
    jsonChunk,
    binLength,
    binType: view.getUint32(binHeaderOffset + 4, true),
    binStart,
    document,
    binary,
  };
};

type Glb = ReturnType<typeof decodeGlb>;

const componentCount = (type: string): number => {
  switch (type) {
    case "VEC3":
      return 3;
    case "VEC4":
      return 4;
    default:
      return 1;
  }
};

const linearize = (channel: number) =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

const factorFor = (colorHex?: string) => {
  const document = decodeGlb(buildMinimalTestGlb(colorHex)).document;

  return document.materials[0]!.pbrMetallicRoughness.baseColorFactor;
};

const readAccessor = (
  glb: Glb,
  accessorIndex: number,
  expectedType: "SCALAR" | "VEC3" | "VEC4",
  componentType: 5126 | 5123,
): number[][] => {
  const accessor = glb.document.accessors[accessorIndex]!;
  const bufferView = glb.document.bufferViews[accessor.bufferView]!;
  const width = componentCount(expectedType);
  const componentBytes = componentType === 5126 ? 4 : 2;
  const elementBytes = width * componentBytes;
  const byteOffset = accessor.byteOffset ?? 0;
  const stride = bufferView.byteStride ?? elementBytes;

  expect([accessor.componentType, accessor.type]).toEqual([componentType, expectedType]);
  expect([byteOffset % componentBytes, stride % componentBytes]).toEqual([0, 0]);
  expect(stride).toBeGreaterThanOrEqual(elementBytes);
  expect(byteOffset + (accessor.count - 1) * stride + elementBytes).toBeLessThanOrEqual(
    bufferView.byteLength,
  );

  const view = new DataView(
    glb.binary.buffer,
    glb.binary.byteOffset + bufferView.byteOffset + byteOffset,
    bufferView.byteLength - byteOffset,
  );

  const decoder =
    componentType === 5126
      ? (at: number) => view.getFloat32(at, true)
      : (at: number) => view.getUint16(at, true);

  const rows: number[][] = [];

  for (let row = 0; row < accessor.count; row++) {
    const values: number[] = [];

    for (let column = 0; column < width; column++) {
      values.push(decoder(row * stride + column * componentBytes));
    }

    rows.push(values);
  }

  return rows;
};

const readFloats = (glb: Glb, accessorIndex: number, type: "SCALAR" | "VEC3" | "VEC4") =>
  readAccessor(glb, accessorIndex, type, 5126);

const readIndices = (glb: Glb, accessorIndex: number) =>
  readAccessor(glb, accessorIndex, "SCALAR", 5123).map((row) => row[0]!);

describe("orbit camera positioning", () => {
  test("cardinal azimuths circle the target in right-handed Y-up coordinates", () => {
    const target: Vec3 = [1, 2, 3];

    expectVec(orbitCameraPosition(target, 5, 0, 0), [1, 2, 8]);
    expectVec(orbitCameraPosition(target, 5, 90, 0), [6, 2, 3]);
    expectVec(orbitCameraPosition(target, 5, 180, 0), [1, 2, -2]);
    expectVec(orbitCameraPosition(target, 5, 270, 0), [-4, 2, 3]);
  });
  test("elevation lifts the camera while the horizontal radius shrinks", () => {
    expectVec(orbitCameraPosition([0, 0, 0], Math.SQRT2, 0, 45), [0, 1, 1]);
    expectVec(orbitCameraPosition([0, 0, 0], Math.SQRT2, 90, -45), [1, -1, 0]);
    expectVec(orbitCameraPosition([4, 5, 6], 2, 0, 60), [4, 5 + Math.sqrt(3), 7]);
  });
  test("poles clamp just short of vertical and non-finite inputs fall back safely", () => {
    const radians = (89.9 * Math.PI) / 180;
    const pole: Vec3 = [0, 10 * Math.sin(radians), 10 * Math.cos(radians)];
    const negative = orbitCameraPosition([0, 0, 0], 10, 0, -89.9);

    expectVec(orbitCameraPosition([0, 0, 0], 10, 0, 89.9), pole);
    expectVec(orbitCameraPosition([0, 0, 0], 10, 0, 90), pole);
    expectVec(orbitCameraPosition([0, 0, 0], 10, 0, -90), negative);
    expectVec(orbitCameraPosition([0, 0, 0], 4, Number.NaN, Number.NaN), [0, 0, 4]);
    expectVec(orbitCameraPosition([0, 0, 0], Number.NaN, 0, 0), [0, 0, 1]);
    expectVec(orbitCameraPosition([0, 0, 0], -5, 0, 0), [0, 0, 1e-4]);
  });
});

describe("camera resolution", () => {
  test("passes a plain camera through and fills default up, near and far", () => {
    expect(resolveCamera({ fov: 35, position: [3, 4, 5], target: [1, 2, 3] })).toEqual({
      fov: 35,
      position: [3, 4, 5],
      target: [1, 2, 3],
      up: [0, 1, 0],
      near: 0.1,
      far: 1000,
    });
  });
  test("orbit mode overrides the static position and target", () => {
    const orbit = { target: [0, 1, 0], radius: 10, azimuthDeg: 90, elevationDeg: 0 } as const;

    const resolved = resolveCamera({
      fov: 50,
      position: [99, 99, 99],
      target: [98, 98, 98],
      orbit,
    });

    expectVec(resolved.position, [10, 1, 0]);
    expectVec(resolved.target, [0, 1, 0]);
    expect([resolved.fov, resolved.near, resolved.far]).toEqual([50, 0.1, 1000]);
  });
  test("clamps fov, near, far and up into renderable ranges", () => {
    const base = { fov: 60, position: [0, 0, 0], target: [0, 0, 0] } as const;
    const high = resolveCamera({ ...base, fov: 500, near: 0, far: 5 });
    const low = resolveCamera({ ...base, fov: 0, near: 0.0001, far: 0 });

    const nonFinite = resolveCamera({
      ...base,
      fov: Number.NaN,
      up: [0, 0, 0],
      near: Number.NaN,
      far: Number.POSITIVE_INFINITY,
    });

    expect([high.fov, high.near, high.far]).toEqual([175, 0.1, 5]);
    expect(resolveCamera({ ...base, near: 0.1, far: 0.15 }).far).toBe(0.15);
    expect([low.fov, low.near, low.far]).toEqual([1, 0.001, 0.101]);
    expect([nonFinite.fov, nonFinite.near, nonFinite.far]).toEqual([45, 0.1, 1000]);
    expect(nonFinite.up).toEqual([0, 1, 0]);

    const tilted = resolveCamera({ ...base, up: [0, 2, 0], near: -1, far: 0.05 });

    expect([tilted.up, tilted.near, tilted.far]).toEqual([[0, 2, 0], 0.1, 0.2]);
    expect(resolveCamera({ ...base, up: [Number.NaN, 1, 0] }).up).toEqual([0, 1, 0]);
  });
});

describe("3D scale and clip math", () => {
  test("normalizeScale fills missing, scalar and non-finite components with 1", () => {
    expect(normalizeScale()).toEqual([1, 1, 1]);
    expect(normalizeScale(3)).toEqual([3, 3, 3]);
    expect(normalizeScale(-2)).toEqual([-2, -2, -2]);
    expect(normalizeScale(Number.NaN)).toEqual([1, 1, 1]);
    expect(normalizeScale(Number.POSITIVE_INFINITY)).toEqual([1, 1, 1]);
    expect(normalizeScale([2, 3, 4])).toEqual([2, 3, 4]);
    expect(normalizeScale([2, Number.NaN, -4])).toEqual([2, 1, -4]);
    expect(normalizeScale([Number.POSITIVE_INFINITY, 0, 5])).toEqual([1, 0, 5]);
  });
  test("auto-fit grounds off-center bounds at y = 0 and centers X/Z at the target height", () => {
    const fit = computeAutoFitScale([-2, 1, 3], [4, 5, 7], 8);

    expect(fit.scale).toBe(2);
    expectVec(fit.offset, [-2, -2, -10]);
    closeTo(fit.offset[1] + 1 * fit.scale, 0);
    closeTo(fit.offset[0] + ((-2 + 4) / 2) * fit.scale, 0);
    closeTo(fit.offset[2] + ((3 + 7) / 2) * fit.scale, 0);
    closeTo((5 - 1) * fit.scale, 8);
  });
  test("zero-height bounds fit by the widest horizontal span and degenerate bounds stay at scale 1", () => {
    const spanX = computeAutoFitScale([-2, 1, -0.5], [0, 1, 0.5], 4);
    const spanZ = computeAutoFitScale([-0.5, 1, -2], [0.5, 1, 0], 4);
    const point = computeAutoFitScale([3, 3, 3], [3, 3, 3], 10);
    const fallback = computeAutoFitScale([0, 0, 0], [2, 4, 6], Number.NaN);

    expect([spanX.scale, spanZ.scale]).toEqual([2, 2]);
    expectVec(spanX.offset, [2, -2, 0]);
    expectVec(spanZ.offset, [0, -2, 2]);
    closeTo(spanX.offset[1] + spanX.scale, 0);
    expect(point.scale).toBe(1);
    expectVec(point.offset, [-3, -3, -3]);
    expect(fallback.scale).toBe(0.25);
    expect(computeAutoFitScale([0, 0, 0], [2, 4, 6], -3).scale).toBe(0.25);
  });
  test("empty or inverted bounds return the identity transform", () => {
    const infinity = Number.POSITIVE_INFINITY;
    const emptyMin: Vec3 = [infinity, infinity, infinity];
    const emptyMax: Vec3 = [-infinity, -infinity, -infinity];

    const invalid = [
      computeAutoFitScale(emptyMin, emptyMax, 4),
      computeAutoFitScale([0, 2, 0], [0, 1, 0], 4),
      computeAutoFitScale([2, 0, 0], [1, 0, 0], 4),
      computeAutoFitScale([0, 0, 2], [0, 0, 1], 4),
      computeAutoFitScale([Number.NaN, 0, 0], [1, 1, 1], 4),
    ];

    for (const fit of invalid) expect(fit).toEqual({ scale: 1, offset: [0, 0, 0] });
  });
  test("looping clips wrap positive and negative times and snap exact multiples to zero", () => {
    expect(resolveClipTime(0, 2, true)).toBe(0);
    expect(resolveClipTime(0.75, 2, true)).toBe(0.75);
    expect(resolveClipTime(2.75, 2, true)).toBe(0.75);
    expect(resolveClipTime(5, 2, true)).toBe(1);
    expect(resolveClipTime(-0.25, 2, true)).toBe(1.75);
    expect(resolveClipTime(-3.5, 2, true)).toBe(0.5);
    expect(Object.is(resolveClipTime(2, 2, true), 0)).toBeTrue();
    expect(Object.is(resolveClipTime(-4, 2, true), 0)).toBeTrue();
    expect(resolveClipTime(2 - Number.EPSILON, 2, true)).toBe(2 - Number.EPSILON);
    expect(resolveClipTime(-Number.EPSILON, 2, true)).toBe(2 - Number.EPSILON);
  });
  test("non-looping clips clamp to the duration, and invalid durations resolve to zero", () => {
    expect(resolveClipTime(-2, 2, false)).toBe(0);
    expect(resolveClipTime(0, 2, false)).toBe(0);
    expect(Object.is(resolveClipTime(-0, 2, false), 0)).toBeTrue();
    expect(resolveClipTime(1.25, 2, false)).toBe(1.25);
    expect(resolveClipTime(3, 2, false)).toBe(2);
    expect(resolveClipTime(Number.NaN, 2, false)).toBe(0);
    expect(resolveClipTime(Number.POSITIVE_INFINITY, 2, true)).toBe(0);
    expect(resolveClipTime(1, 0, true)).toBe(0);
    expect(resolveClipTime(1, -2, false)).toBe(0);
    expect(resolveClipTime(1, Number.NaN, true)).toBe(0);
    expect(resolveClipTime(1, Number.POSITIVE_INFINITY, false)).toBe(0);
  });
});

describe("minimal glTF 2.0 GLB fixture", () => {
  test("header frames a little-endian version 2 container with 4-byte aligned JSON and BIN chunks", () => {
    const bytes = buildMinimalTestGlb();
    const glb = decodeGlb(bytes);
    const jsonText = glb.jsonChunk.replace(/ +$/u, "");

    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("glTF");
    expect([glb.magic, glb.version, glb.totalLength]).toEqual([0x46546c67, 2, bytes.byteLength]);
    expect([glb.jsonType, glb.binType]).toEqual([0x4e4f534a, 0x004e4942]);
    expect([glb.jsonLength % 4, glb.binLength % 4]).toEqual([0, 0]);
    expect(glb.binStart + glb.binLength).toBe(bytes.byteLength);
    expect(glb.totalLength).toBe(12 + 8 + glb.jsonLength + 8 + glb.binLength);
    expect(jsonText.endsWith("}")).toBeTrue();
    expect(glb.jsonChunk.length - jsonText.length).toBeLessThan(4);
    expect(glb.document.asset.version).toBe("2.0");
  });
  test("the unit cube has exact POSITION bounds and outward unit normals on every corner", () => {
    const glb = decodeGlb(buildMinimalTestGlb());
    const document = glb.document;
    const primitive = document.meshes[0]!.primitives[0]!;
    const positionAccessor = document.accessors[primitive.attributes.POSITION]!;
    const normalAccessor = document.accessors[primitive.attributes.NORMAL]!;
    const positions = readFloats(glb, primitive.attributes.POSITION, "VEC3");
    const normals = readFloats(glb, primitive.attributes.NORMAL, "VEC3");

    expect([positionAccessor.type, positionAccessor.componentType]).toEqual(["VEC3", 5126]);
    expect([positionAccessor.count, normalAccessor.count, normals.length]).toEqual([24, 24, 24]);
    expect(positionAccessor.min).toEqual([-0.5, -0.5, -0.5]);
    expect(positionAccessor.max).toEqual([0.5, 0.5, 0.5]);

    const axes = [0, 1, 2];
    const actualMin = axes.map((axis) => Math.min(...positions.map((row) => row[axis]!)));
    const actualMax = axes.map((axis) => Math.max(...positions.map((row) => row[axis]!)));

    expect(actualMin).toEqual([-0.5, -0.5, -0.5]);
    expect(actualMax).toEqual([0.5, 0.5, 0.5]);

    positions.forEach((position, index) => {
      const normal = normals[index]!;
      const axis = normal.findIndex((value) => value !== 0);

      expect(position.every((value) => Math.abs(value) === 0.5)).toBeTrue();
      expect(axis).toBeGreaterThanOrEqual(0);
      expect(Math.abs(normal[axis]!)).toBe(1);
      expect(normal.filter((value) => value !== 0).length).toBe(1);
      expect(position[axis]).toBe(normal[axis]! * 0.5);
    });
  });
  test("36 unsigned short indices form 12 outward counter-clockwise triangles covering all six faces", () => {
    const glb = decodeGlb(buildMinimalTestGlb());
    const primitive = glb.document.meshes[0]!.primitives[0]!;
    const indexAccessor = glb.document.accessors[primitive.indices]!;
    const positions = readFloats(glb, primitive.attributes.POSITION, "VEC3");
    const normals = readFloats(glb, primitive.attributes.NORMAL, "VEC3");
    const indices = readIndices(glb, primitive.indices);
    const triangleNormals = new Set<string>();

    expect([indexAccessor.componentType, indexAccessor.type]).toEqual([5123, "SCALAR"]);
    expect(indexAccessor.count).toBe(36);
    expect(new Set(indices).size).toBe(24);
    expect(indices.every((index) => index < 24)).toBeTrue();

    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const a = positions[indices[triangle]!]!;
      const b = positions[indices[triangle + 1]!]!;
      const c = positions[indices[triangle + 2]!]!;
      const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];

      const normal = [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
      ];

      for (const slot of [triangle, triangle + 1, triangle + 2])
        expectFloatVec(normal, normals[indices[slot]!]!);
      triangleNormals.add(normal.join(","));
    }

    expect(triangleNormals.size).toBe(6);
  });
  test("buffer views stay aligned and inside the BIN buffer", () => {
    const glb = decodeGlb(buildMinimalTestGlb());
    const document = glb.document;
    const buffer = document.buffers[0]!;

    expect(buffer.byteLength).toBeLessThanOrEqual(glb.binLength);
    expect(glb.binLength - buffer.byteLength).toBeLessThan(4);
    expect(document.bufferViews.every((view) => view.byteOffset % 4 === 0)).toBeTrue();

    for (const bufferView of document.bufferViews) {
      expect(bufferView.buffer).toBe(0);
      expect(bufferView.byteOffset + bufferView.byteLength).toBeLessThanOrEqual(buffer.byteLength);
      expect(bufferView.byteLength % 4).toBe(0);
    }
  });
  test("spin_bob rotates around Y by quarter turns and bobs translation over the shared timeline", () => {
    const glb = decodeGlb(buildMinimalTestGlb());
    const animation = glb.document.animations[0]!;
    const channelFor = (path: string) => animation.channels.find((c) => c.target.path === path)!;
    const rotationChannel = channelFor("rotation");
    const translationChannel = channelFor("translation");
    const rotationSampler = animation.samplers[rotationChannel.sampler]!;
    const translationSampler = animation.samplers[translationChannel.sampler]!;
    const inputAccessor = glb.document.accessors[rotationSampler.input]!;

    expect(animation.name).toBe("spin_bob");
    expect(animation.channels).toHaveLength(2);
    expect([rotationChannel.target.node, translationChannel.target.node]).toEqual([0, 0]);
    expect(glb.document.nodes[0]!.mesh).toBe(0);
    expect(translationSampler.input).toBe(rotationSampler.input);

    for (const sampler of [rotationSampler, translationSampler])
      expect(sampler.interpolation).toBe("LINEAR");

    const times = readFloats(glb, rotationSampler.input, "SCALAR");
    const rotations = readFloats(glb, rotationSampler.output, "VEC4");
    const translations = readFloats(glb, translationSampler.output, "VEC3");

    expect(times.map((row) => row[0]!)).toEqual([0, 0.5, 1, 1.5, 2]);
    expect([inputAccessor.type, inputAccessor.componentType]).toEqual(["SCALAR", 5126]);
    expect([inputAccessor.min, inputAccessor.max]).toEqual([[0], [2]]);
    expect([rotations.length, translations.length]).toEqual([5, 5]);

    times.forEach((row, index) => {
      const halfAngle = (row[0]! * Math.PI) / 2;
      const expected = [0, Math.sin(halfAngle), 0, Math.cos(halfAngle)];
      const rotation = rotations[index]!;

      expectFloatVec(rotation, expected);
      expect(Math.abs(Math.hypot(...rotation) - 1)).toBeLessThan(1e-6);
    });

    expect(translations).toEqual([
      [0, 0, 0],
      [0, 0.25, 0],
      [0, 0, 0],
      [0, 0.25, 0],
      [0, 0, 0],
    ]);
  });
  test("baseColorFactor linearizes the default and custom sRGB colors", () => {
    const fallback = factorFor();

    [0x38 / 255, 0xbd / 255, 0xf8 / 255].forEach((channel, index) =>
      closeTo(fallback[index]!, linearize(channel)),
    );
    expect(fallback[3]).toBe(1);
    expect(fallback[0]!).toBeLessThan(0x38 / 255);
    expect(factorFor("#38bdf8")).toEqual(fallback);
    expect(factorFor("#ff0000")).toEqual([1, 0, 0, 1]);
    expect(factorFor("#000000")).toEqual([0, 0, 0, 1]);

    const gray = factorFor("#808080");

    for (const index of [0, 1, 2]) closeTo(gray[index]!, linearize(0x80 / 255));
    expect(gray[3]).toBe(1);
  });
});
