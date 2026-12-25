import { expect, test } from "bun:test";

import { createPlaybackSampler, type SamplerGeometry } from "../web/src/parity/sampler.ts";

const GEOMETRY: SamplerGeometry = {
  width: 12,
  height: 8,
  barcode: { y: 2, columns: 12, threshold: 128 },
  overlay: { y: 6, originX: 0, stepX: 2, offset: 0, threshold: 160 },
  flash: { x: 5, y: 4 },
  redFlash: [{ x: 9, y: 4 }],
};

let readbacks = 0;

type PutPixel = (x: number, y: number, red: number, green: number, blue: number) => void;

type DrawArgs = [number, number, number, number, number, number, number, number, number];

interface StageCanvas {
  readonly width: number;
  readonly height: number;
  getContext(kind: string, options?: { readonly alpha?: boolean }): object | null;
}

function region(
  pixels: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const data = new Uint8ClampedArray(w * h * 4);

  readbacks++;

  for (let row = 0; row < h; row++) {
    const from = ((y + row) * width + x) * 4;
    data.set(pixels.subarray(from, from + w * 4), row * w * 4);
  }

  return data;
}

class FakeStage implements StageCanvas {
  width = 0;
  height = 0;
  pixels = new Uint8ClampedArray(0);

  getContext(kind: string, options?: { readonly alpha?: boolean }) {
    if (kind !== "2d" || options?.alpha !== false) return null;

    return {
      getImageData: (x: number, y: number, w: number, h: number) => ({
        data: region(this.pixels, this.width, x, y, w, h),
      }),
    };
  }

  paint(width: number, height: number, draw: (put: PutPixel) => void) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);

    for (let index = 3; index < this.pixels.length; index += 4) this.pixels[index] = 255;
    draw((x, y, red, green, blue) => {
      this.pixels.set([red, green, blue], (y * width + x) * 4);
    });
  }
}

class FakeStrip {
  static mode: "copy" | "skip" | "throw" = "copy";
  readonly pixels: Uint8ClampedArray;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
  }
  getContext(kind: string) {
    if (kind !== "2d") return null;

    return {
      imageSmoothingEnabled: true,
      isContextLost: () => false,
      drawImage: (source: StageCanvas, ...args: DrawArgs) => {
        const [sx, sy, sw, sh, dx, dy] = args;

        if (FakeStrip.mode === "throw") throw new Error("copy failed");

        if (FakeStrip.mode === "skip") return;

        if (!(source instanceof FakeStage)) throw new Error("strip copies only the fake stage");

        for (let y = 0; y < sh; y++)
          for (let x = 0; x < sw; x++)
            for (let c = 0; c < 4; c++)
              this.pixels[((dy + y) * this.width + dx + x) * 4 + c] =
                source.pixels[((sy + y) * source.width + sx + x) * 4 + c] ?? 0;
      },
      getImageData: (x: number, y: number, w: number, h: number) => ({
        data: region(this.pixels, this.width, x, y, w, h),
      }),
    };
  }
}

// SAFETY: createPlaybackSampler reads only width, height and getContext from the stage.
const asCanvas = (stage: StageCanvas): HTMLCanvasElement => stage as HTMLCanvasElement;

function withFakes(run: () => void) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  readbacks = 0;
  FakeStrip.mode = "copy";
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: FakeStrip });

  try {
    run();
  } finally {
    if (saved !== undefined) Object.defineProperty(globalThis, "OffscreenCanvas", saved);
    else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  }
}

test("captures decode painted pixels in order and read back only once", () => {
  withFakes(() => {
    const stage = new FakeStage();
    const sampler = createPlaybackSampler(asCanvas(stage), GEOMETRY, 4);
    stage.paint(12, 8, (put) => {
      for (const x of [0, 3, 6, 9]) put(x, 2, 255, 255, 255);

      for (let x = 4; x < 12; x++) put(x, 6, 0, 0, 255);
      put(5, 4, 255, 255, 255);
      put(9, 4, 255, 0, 0);
    });
    sampler.capture(100, 2.5);
    stage.paint(6, 4, (put) => {
      for (let x = 0; x < 3; x++) put(x, 1, 255, 255, 255);

      for (let x = 1; x < 6; x++) put(x, 3, 0, 0, 255);
      put(5, 2, 255, 0, 0);
    });
    sampler.capture(116, 0.25);
    stage.paint(0, 0, () => {});
    sampler.capture(132, 7.75);
    expect(readbacks).toBe(0);
    expect(sampler.read()).toEqual([
      { t: 100, clock: 2.5, source: 585, overlay: 2, flash: true, overlayFlash: true },
      { t: 116, clock: 0.25, source: 63, overlay: 1, flash: false, overlayFlash: true },
      { t: 132, clock: 7.75, source: null, overlay: null, flash: false, overlayFlash: false },
    ]);
    expect(readbacks).toBe(1);
  });
});

test("failures throw instead of dropping samples", () => {
  withFakes(() => {
    const stage = new FakeStage();
    stage.paint(12, 8, () => {});
    expect(() => createPlaybackSampler(asCanvas(stage), GEOMETRY, 16385)).toThrow(/cannot hold/);
    expect(() =>
      createPlaybackSampler(asCanvas(stage), { ...GEOMETRY, width: 4096 }, 16384),
    ).toThrow(/cannot hold/);
    const sampler = createPlaybackSampler(asCanvas(stage), GEOMETRY, 1);
    FakeStrip.mode = "throw";
    expect(() => sampler.capture(1, 0.5)).toThrow("copy failed");
    FakeStrip.mode = "copy";
    sampler.capture(2, 0.75);
    expect(() => sampler.capture(3, 0.9)).toThrow(/filled/);
    expect(sampler.read().map((sample) => [sample.t, sample.clock])).toEqual([[2, 0.75]]);
    const skipped = createPlaybackSampler(asCanvas(stage), GEOMETRY, 1);
    FakeStrip.mode = "skip";
    skipped.capture(1, 0.5);
    expect(() => skipped.read()).toThrow(/not copied/);
  });
});
