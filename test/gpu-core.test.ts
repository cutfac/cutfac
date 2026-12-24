import { describe, expect, test } from "bun:test";

import { placement, type Scene } from "../src/core/composition.ts";
import {
  buildCompositionGpuFrame,
  type CompositionPaintInput,
} from "../web/src/lib/composition-gpu.ts";
import type { PaintLayer } from "../web/src/lib/composition-paint.ts";
import {
  BLUR_UNIFORM_BYTES,
  FULL_UV_RECT,
  POSTFX_UNIFORM_BYTES,
  QUAD_UNIFORM_BYTES,
  RECT_UNIFORM_BYTES,
  applyAffine2D,
  computeAffine2D,
  computeFitTransform,
  computeFitUvRect,
  computeRectShadowPadding,
  hasActivePostFx,
  isNeutralColorGrade,
  packBlurUniforms,
  packPostFxUniforms,
  packQuadUniforms,
  packRectUniforms,
  parseCssColor,
  planDualKawaseChain,
} from "../web/src/lib/gpu/index.ts";
import type { GpuColorGrade, GpuRectLayer } from "../web/src/lib/gpu/index.ts";

const closeTo = (actual: number, expected: number) => expect(actual).toBeCloseTo(expected, 10);

const expectBufferCloseTo = (actual: Float32Array, expected: readonly number[]) => {
  expect(actual.length).toBe(expected.length);

  for (const [index, value] of expected.entries()) expect(actual[index]!).toBeCloseTo(value, 5);
};

const expectPoint = (point: readonly [number, number], x: number, y: number) => {
  closeTo(point[0], x);
  closeTo(point[1], y);
};

const sizes = [QUAD_UNIFORM_BYTES, RECT_UNIFORM_BYTES, POSTFX_UNIFORM_BYTES, BLUR_UNIFORM_BYTES];

const baseRect: GpuRectLayer = {
  kind: "rect",
  transform: { x: 0, y: 0, width: 10, height: 10 },
  fill: [0, 0, 0, 1],
};

const blurPass = {
  direction: "down",
  srcWidth: 640,
  srcHeight: 360,
  dstWidth: 320,
  dstHeight: 180,
  offset: 1.5,
  srcLevel: 0,
  dstLevel: 1,
} as const;

// SAFETY: the frame adapter only carries these handles into the GPU layer spec and reads their box dimensions.
const stubs = {
  bitmap: {} as ImageBitmap,
  cached: {} as OffscreenCanvas,
  video: {} as HTMLVideoElement,
  sheet: { width: 640, height: 180 } as ImageBitmap,
};

const scrubTile = { image: stubs.sheet, cell: 5, width: 160, height: 90, columns: 4 };

const scene: Scene = {
  id: "shot",
  frames: 3,
  background: "#102030",
  layers: [
    {
      id: "box",
      kind: "box",
      x: 100,
      y: 100,
      toX: 300,
      toY: 200,
      width: 120,
      height: 80,
      opacity: 0.5,
      motion: { from: 0, until: 3 },
      color: "#ff8800",
    },
    {
      id: "still",
      kind: "image",
      x: 320,
      y: 180,
      width: 200,
      height: 100,
      src: "pictures/still.png",
    },
    {
      id: "caption",
      kind: "text",
      x: 320,
      y: 200,
      size: 20,
      text: "Hi",
      color: "#ffffff",
      opacity: 0,
    },
  ],
};

const box = scene.layers[0]!,
  image = scene.layers[1]!,
  caption = scene.layers[2]!;

const stillAsset = { key: "still-key", url: "still.png", width: 200, height: 100 };

const layers: readonly PaintLayer[] = [
  { asset: undefined, layer: box, span: placement(box, scene.frames) },
  { asset: stillAsset, layer: image, span: placement(image, scene.frames) },
  { asset: stillAsset, layer: caption, span: placement(caption, scene.frames) },
];

const input: CompositionPaintInput = {
  width: 640,
  height: 360,
  pixelWidth: 1280,
  pixelHeight: 720,
  scene,
  frame: 1,
  layers,
  getBitmap: (key) => (key === "still-key" ? stubs.bitmap : undefined),
  fade: 0.4,
};

describe("2D affine transforms", () => {
  test("identity maps the local box to the canvas placement", () => {
    const matrix = computeAffine2D({ x: 40, y: 60, width: 120, height: 80 });
    expect(matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, tx: 40, ty: 60 });
    expectPoint(applyAffine2D(matrix, 0, 0), 40, 60);
    expectPoint(applyAffine2D(matrix, 120, 80), 160, 140);
  });
  test("a quarter turn rotates around the center or the top-left anchor", () => {
    const centered = computeAffine2D({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      rotation: Math.PI / 2,
    });

    expectPoint(applyAffine2D(centered, 0, 0), 85, -5);
    expectPoint(applyAffine2D(centered, 100, 50), 35, 95);
    expectPoint(applyAffine2D(centered, 50, 25), 60, 45);

    const topLeft = computeAffine2D({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      anchorX: 0,
      anchorY: 0,
      rotation: Math.PI / 2,
    });

    expectPoint(applyAffine2D(topLeft, 0, 0), 10, 20);
    expectPoint(applyAffine2D(topLeft, 100, 0), 10, 120);
    expectPoint(applyAffine2D(topLeft, 0, 50), -40, 20);
  });
  test("non-uniform scale applies in local space before the rotation around the pivot", () => {
    const matrix = computeAffine2D({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      scaleX: 2,
      scaleY: 0.5,
      rotation: Math.PI / 2,
    });

    expectPoint(applyAffine2D(matrix, 100, 50), 37.5, 125);
    expectPoint(applyAffine2D(matrix, 50, 25), 50, 25);
  });
});

describe("cover, contain and sub-rect fit math", () => {
  test("a wide source covers a tall destination by cropping U symmetrically at matching aspect", () => {
    const rect = computeFitUvRect(1920, 1080, 1080, 1920, "cover");
    closeTo(rect.u0 + rect.u1, 1);
    expect([rect.v0, rect.v1]).toEqual([0, 1]);
    closeTo(rect.u0, 175 / 512);
    closeTo(rect.u1, 337 / 512);
    closeTo((1920 * (rect.u1 - rect.u0)) / (1080 * (rect.v1 - rect.v0)), 1080 / 1920);
  });
  test("a tall source covers a wide destination by cropping V symmetrically at matching aspect", () => {
    const rect = computeFitUvRect(1080, 1920, 1920, 1080, "cover");
    closeTo(rect.v0 + rect.v1, 1);
    expect([rect.u0, rect.u1]).toEqual([0, 1]);
    closeTo(rect.v0, 175 / 512);
    closeTo(rect.v1, 337 / 512);
    closeTo((1080 * (rect.u1 - rect.u0)) / (1920 * (rect.v1 - rect.v0)), 1920 / 1080);
  });
  test("insets a sprite-sheet cell by a half texel to stop linear bleed", () => {
    const cell = { u0: 0.5, v0: 0.5, u1: 0.75, v1: 0.75 };
    const rect = computeFitUvRect(640, 360, 160, 90, "cover", cell);
    const insetU = 0.5 / 640;
    const insetV = 0.5 / 360;
    expect(rect.u0).toBeGreaterThanOrEqual(cell.u0 + insetU);
    expect(rect.u1).toBeLessThanOrEqual(cell.u1 - insetU);
    expect(rect.v0).toBeGreaterThanOrEqual(cell.v0 + insetV);
    expect(rect.v1).toBeLessThanOrEqual(cell.v1 - insetV);
    closeTo(rect.u0 + rect.u1, cell.u0 + cell.u1);
    closeTo(rect.v0 + rect.v1, cell.v0 + cell.v1);
    const aspect = (640 * (rect.u1 - rect.u0)) / (360 * (rect.v1 - rect.v0));
    expect(Math.abs(aspect - 16 / 9)).toBeLessThan(0.02);
  });
  test("contain centers an inset destination box while preserving source aspect and extra fields", () => {
    const fitted = computeFitTransform(
      1920,
      1080,
      { x: 0, y: 0, width: 1080, height: 1920, rotation: 0.3, opacity: 0.75 },
      "contain",
    );

    expect([fitted.x, fitted.y, fitted.width, fitted.height]).toEqual([0, 656.25, 1080, 607.5]);
    closeTo(fitted.width / fitted.height, 1920 / 1080);
    expect(fitted.rotation).toBe(0.3);
    expect(fitted.opacity).toBe(0.75);
  });
  test("contain and stretch do not crop the full source UV rect", () => {
    expect(computeFitUvRect(1920, 1080, 1080, 1920, "contain")).toEqual(FULL_UV_RECT);
    expect(computeFitUvRect(1920, 1080, 1080, 1920, "stretch")).toEqual(FULL_UV_RECT);
    const transform = { x: 10, y: 20, width: 300, height: 200, rotation: 0.4 };
    expect(computeFitTransform(1920, 1080, transform, "cover")).toEqual(transform);
    expect(computeFitTransform(1920, 1080, transform, "stretch")).toEqual(transform);
  });
});

describe("16-byte aligned uniform packing", () => {
  test("uniform byte sizes are 16-byte aligned and match the packed buffer lengths", () => {
    expect(sizes).toEqual([80, 176, 48, 32]);
    expect(sizes.every((bytes) => bytes % 16 === 0)).toBeTrue();

    const packed = [
      packQuadUniforms({ x: 0, y: 0, width: 10, height: 10 }, 100, 100, FULL_UV_RECT, 0, false),
      packRectUniforms(baseRect, 100, 100),
      packPostFxUniforms(undefined, 100, 100),
      packBlurUniforms(blurPass),
    ];

    expect(packed.map((buffer) => buffer.byteLength)).toEqual(sizes);
  });
  test("quad uniforms pack affine rows, canvas size, shape, opacity, UV rect and premultiplied flag", () => {
    const transform = { x: 10, y: 20, width: 10, height: 5, rotation: Math.PI / 2, opacity: 0.5 };

    const uv = { u0: 0.25, v0: 0.5, u1: 0.75, v1: 1 };
    const out = new Float32Array(QUAD_UNIFORM_BYTES / 4).fill(-1);
    const packed = packQuadUniforms(transform, 640, 360, uv, 8, true, out);
    expect(packed).toBe(out);
    expectBufferCloseTo(packed.slice(0, 12), [0, -1, 17.5, 640, 1, 0, 17.5, 360, 10, 5, 8, 0.5]);
    expectBufferCloseTo(packed.slice(12, 16), [0.25, 0.5, 0.75, 1]);
    expectBufferCloseTo(packed.slice(16, 20), [1, 0, 0, 0]);
  });
  test("rect uniforms pack fill, gradient, border, shadow and expanded shadow padding", () => {
    const fill = [0.25, 0.5, 0.75, 1] as const;
    const startColor = [0.125, 0.25, 0.375, 1] as const;
    const endColor = [0.5, 0.625, 0.75, 1] as const;
    const borderColor = [1, 0.5, 0, 1] as const;
    const shadowColor = [0, 0, 0.25, 0.5] as const;

    const layer: GpuRectLayer = {
      kind: "rect",
      transform: { x: 30, y: 40, width: 200, height: 100, opacity: 0.8 },
      fill,
      gradient: { startColor, endColor, angleRad: Math.PI / 4 },
      cornerRadius: 12,
      border: { width: 4, color: borderColor },
      shadow: { offsetX: 3, offsetY: -5, blur: 6, color: shadowColor },
    };

    const packed = packRectUniforms(layer, 800, 600);
    expectBufferCloseTo(packed.slice(0, 12), [1, 0, 30, 800, 0, 1, 40, 600, 200, 100, 12, 0.8]);
    expectBufferCloseTo(packed.slice(12, 16), [24, 29, 27, 24]);
    expectBufferCloseTo(packed.slice(16, 20), fill);
    expectBufferCloseTo(packed.slice(20, 24), startColor);
    expectBufferCloseTo(packed.slice(24, 28), endColor);
    expectBufferCloseTo(packed.slice(28, 32), [1, Math.SQRT1_2, Math.SQRT1_2, 0]);
    expectBufferCloseTo(packed.slice(32, 36), borderColor);
    expectBufferCloseTo(packed.slice(36, 40), [4, 3, -5, 6]);
    expectBufferCloseTo(packed.slice(40, 44), shadowColor);
  });
  test("shadow padding grows with blur, border and directional offsets", () => {
    expect(computeRectShadowPadding(baseRect)).toEqual([2, 2, 2, 2]);

    const shadowed = computeRectShadowPadding({
      ...baseRect,
      border: { width: 3, color: [1, 1, 1, 1] },
      shadow: { offsetX: -7, offsetY: 11, blur: 5, color: [0, 0, 0, 0.5] },
    });

    expect(shadowed).toEqual([27, 20, 20, 31]);
  });
  test("post-FX uniforms hold the neutral identity by default and pack grade, fade and texel size", () => {
    const neutral = packPostFxUniforms(undefined, 640, 360);
    expectBufferCloseTo(neutral, [0, 1, 1, 0, 0, 0, 1, 0, 640, 360, 1 / 640, 1 / 360]);
    const out = new Float32Array(POSTFX_UNIFORM_BYTES / 4);

    const packed = packPostFxUniforms(
      {
        grade: {
          exposure: 0.5,
          contrast: 1.25,
          saturation: 0.75,
          temperature: 0.125,
          tint: -0.25,
          vignette: 0.5,
        },
        fade: 0.4,
      },
      800,
      600,
      out,
    );

    expect(packed).toBe(out);
    expectBufferCloseTo(packed.slice(0, 8), [0.5, 1.25, 0.75, 0.5, 0.125, -0.25, 0.4, 0]);
    expectBufferCloseTo(packed.slice(8, 12), [800, 600, 1 / 800, 1 / 600]);
  });
  test("blur uniforms pack inverse source texels, offset and pass dimensions", () => {
    const packed = packBlurUniforms(blurPass);
    expectBufferCloseTo(packed, [1 / 640, 1 / 360, 1.5, 0, 640, 360, 320, 180]);
  });
});

describe("color grade neutrality and post-FX gating", () => {
  test("undefined and default grades are neutral while any single-field change is active", () => {
    expect(isNeutralColorGrade(undefined)).toBeTrue();
    expect(isNeutralColorGrade({})).toBeTrue();
    expect(
      isNeutralColorGrade({
        exposure: 0,
        contrast: 1,
        saturation: 1,
        temperature: 0,
        tint: 0,
        vignette: 0,
      }),
    ).toBeTrue();

    const activeGrades: readonly GpuColorGrade[] = [
      { exposure: 0.05 },
      { contrast: 1.05 },
      { saturation: 0.95 },
      { temperature: -0.05 },
      { tint: 0.05 },
      { vignette: 0.05 },
    ];

    for (const grade of activeGrades) {
      expect(isNeutralColorGrade(grade)).toBeFalse();
      expect(hasActivePostFx({ grade })).toBeTrue();
    }
  });
  test("fade and blur activate post-FX only when they change the frame", () => {
    expect(hasActivePostFx(undefined)).toBeFalse();
    expect(hasActivePostFx({})).toBeFalse();
    expect(hasActivePostFx({ fade: 1, grade: { contrast: 1 }, blur: { radius: 0 } })).toBeFalse();
    expect(hasActivePostFx({ fade: 0.5 })).toBeTrue();
    expect(hasActivePostFx({ blur: { radius: 2 } })).toBeTrue();
  });
});

describe("dual-Kawase mip chain planning", () => {
  test("zero radius, zero dimensions or non-finite inputs yield no passes", () => {
    expect(planDualKawaseChain(1920, 1080, 0)).toEqual([]);
    expect(planDualKawaseChain(1920, 1080, -4)).toEqual([]);
    expect(planDualKawaseChain(0, 1080, 12)).toEqual([]);
    expect(planDualKawaseChain(1920, 0, 12)).toEqual([]);
    expect(planDualKawaseChain(1920, 1080, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(planDualKawaseChain(1920, 1080, Number.NaN)).toEqual([]);
    expect(planDualKawaseChain(Number.POSITIVE_INFINITY, 1080, 12)).toEqual([]);
  });
  test("positive radii plan equal down and up passes that return to the exact source size", () => {
    const cases = [
      { radius: 2, levels: 1, offset: 1 },
      { radius: 12, levels: 4, offset: 0.75 },
      { radius: 48, levels: 6, offset: 0.75 },
    ];

    for (const { radius, levels, offset } of cases) {
      const passes = planDualKawaseChain(1920, 1080, radius);
      expect(passes.length).toBe(levels * 2);

      for (const [index, pass] of passes.entries()) {
        const down = index < levels;
        const level = down ? index : levels - (index - levels);
        expect(pass.direction).toBe(down ? "down" : "up");
        expect(pass.srcLevel).toBe(level);
        expect(pass.dstLevel).toBe(down ? level + 1 : level - 1);
        closeTo(pass.offset, offset);
      }

      const first = passes[0]!;
      const last = passes.at(-1)!;
      expect([first.srcWidth, first.srcHeight]).toEqual([1920, 1080]);
      expect([last.dstWidth, last.dstHeight]).toEqual([1920, 1080]);

      for (const [index, pass] of passes.entries()) {
        const dimensions = [pass.srcWidth, pass.srcHeight, pass.dstWidth, pass.dstHeight];
        expect(
          dimensions.every((dimension) => Number.isInteger(dimension) && dimension > 0),
        ).toBeTrue();
        const previous = passes[index - 1];

        if (previous !== undefined)
          expect([pass.srcWidth, pass.srcHeight]).toEqual([previous.dstWidth, previous.dstHeight]);
      }
    }
  });
});

describe("CSS color parsing", () => {
  test("hex, rgb and rgba forms parse to normalized channels with alpha", () => {
    const cases: readonly (readonly [string, readonly [number, number, number, number]])[] = [
      ["#f80", [1, 0x88 / 255, 0, 1]],
      ["#ff8800", [1, 0x88 / 255, 0, 1]],
      ["#ff880080", [1, 0x88 / 255, 0, 0x80 / 255]],
      ["rgb(255, 128, 0)", [1, 128 / 255, 0, 1]],
      ["rgba(255, 128, 0, 0.5)", [1, 128 / 255, 0, 0.5]],
      ["transparent", [0, 0, 0, 0]],
      ["white", [1, 1, 1, 1]],
    ];

    for (const [css, expected] of cases) {
      const parsed = parseCssColor(css);

      for (const [index, value] of expected.entries()) closeTo(parsed[index]!, value);
    }
  });
  test("invalid inputs fall back to opaque black", () => {
    const invalid = ["", "not-a-color", "#12345", "rgb(1, 2)", "hsl(120, 100%, 50%)"];

    for (const css of invalid) expect(parseCssColor(css)).toEqual([0, 0, 0, 1]);
  });
});

describe("composition scene to GPU frame adapter", () => {
  test("converts background, animated box, bitmap image and fade in layer order", () => {
    const neutral = { scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 };
    expect(buildCompositionGpuFrame(input)).toEqual({
      width: 640,
      height: 360,
      background: [0x10 / 255, 0x20 / 255, 0x30 / 255, 1],
      layers: [
        {
          kind: "rect",
          transform: { ...neutral, x: 140, y: 110, width: 120, height: 80, opacity: 0.5 },
          fill: [1, 0x88 / 255, 0, 1],
        },
        {
          kind: "bitmap",
          cacheKey: "still-key",
          source: stubs.bitmap,
          transform: { ...neutral, x: 220, y: 130, width: 200, height: 100, opacity: 1 },
          fit: "stretch",
        },
        {
          kind: "bitmap",
          cacheKey: "still-key",
          source: stubs.bitmap,
          transform: { ...neutral, x: 0, y: 182, width: 640, height: 36, opacity: 0 },
          fit: "stretch",
        },
      ],
      postFx: { fade: 0.4 },
    });
  });
  test("omits post-FX at full fade and clamps negative fade", () => {
    const open = buildCompositionGpuFrame({ ...input, fade: 1 });
    expect("postFx" in open).toBeFalse();
    expect(buildCompositionGpuFrame({ ...input, fade: -0.5 }).postFx).toEqual({ fade: 0 });
  });
  test("prefers cached over scrub over video and falls back to video", () => {
    const sources = { ...input, scrub: scrubTile, video: stubs.video };
    const cached = buildCompositionGpuFrame({ ...sources, cached: stubs.cached }).layers[0]!;
    const scrub = buildCompositionGpuFrame(sources).layers[0]!;
    const video = buildCompositionGpuFrame({ ...input, video: stubs.video }).layers[0]!;

    if (cached.kind !== "bitmap" || scrub.kind !== "bitmap" || video.kind !== "video")
      throw new Error("unexpected source layer kind");
    expect(cached.source).toBe(stubs.cached);
    expect(scrub.source).toBe(stubs.sheet);
    expect(scrub.fit).toBe("cover");
    expect(scrub.srcRect).toEqual({ u0: 0.25, v0: 0.5, u1: 0.5, v1: 1 });
    expect(video.kind).toBe("video");
    expect(video.source).toBe(stubs.video);
  });
});
