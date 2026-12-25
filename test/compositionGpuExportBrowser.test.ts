import { expect, spyOn, test } from "bun:test";

import type { Composition, Visual } from "../src/core/composition.ts";
import { exportCompositionGpu } from "../web/src/lib/composition-gpu-export.ts";
import { GpuCompositor } from "../web/src/lib/gpu/gpu-compositor.ts";
import { GpuVideoExporter, probeGpuProfile } from "../web/src/lib/gpu/gpu-export.ts";
import type { GpuFrameSpec } from "../web/src/lib/gpu/gpu-types.ts";

function render(layers: Visual[], signal: AbortSignal) {
  const film: Composition = {
    version: 1,
    output: "film.mp4",
    width: 1920,
    height: 1080,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "one", frames: 1, background: "#000000", layers }],
  };

  return exportCompositionGpu({
    film,
    range: { from: 0, until: 1 },
    sourceUrl: (src) => `data:image/png,${src}`,
    captionUrl: () => "",
    signal,
  });
}

const config = { width: 1920, height: 1080, fps: 60 };

const exportSegment = (count: number, codec?: string) =>
  GpuVideoExporter.exportFrames({ ...config, ...(codec && { codec }) }, count, () => ({
    width: 1920,
    height: 1080,
    background: [0, 0, 0, 1],
    layers: [],
  }));

test("offline AVC segments share the probed profile and reject invalid or oversized encoder output", async () => {
  const previous = Object.getOwnPropertyDescriptors(globalThis);

  const device: EventTarget = Object.assign(new EventTarget(), {
    limits: { maxTextureDimension2D: 8192 },
    pushErrorScope() {},
    popErrorScope: async () => null,
    queue: { onSubmittedWorkDone: async () => {} },
  });

  let releases = 0;

  const adapterInfo = {
    vendor: "apple",
    architecture: "apple-m2",
    device: "",
    description: "",
    isFallbackAdapter: false,
  };

  const surface: Pick<
    GpuCompositor,
    "device" | "renderFrame" | "dispose" | "format" | "adapterInfo"
  > = {
    adapterInfo,
    // SAFETY: this replaces the device's limits, error scopes and completion fence.
    device: device as GPUDevice,
    format: "bgra8unorm",
    renderFrame: () => true,
    dispose() {
      releases++;
    },
  };

  using create = spyOn(GpuCompositor, "create");
  // SAFETY: the stub replaces the whole compositor, not its internal WebGPU resources.
  create.mockResolvedValue(surface as GpuCompositor);
  let selected: VideoEncoderConfig | undefined;

  class Chunk implements EncodedVideoChunk {
    readonly duration = 16667;
    constructor(
      readonly timestamp: number,
      readonly type: EncodedVideoChunk["type"] = "key",
      readonly byteLength = 5,
    ) {}
    copyTo(destination: Parameters<EncodedVideoChunk["copyTo"]>[0]) {
      if (destination instanceof Uint8Array) destination.set([0, 0, 0, 1, 0x65]);
    }
  }

  let chunks: Chunk[] = [];

  class Encoder {
    static async isConfigSupported() {
      return { supported: true };
    }
    constructor(private readonly init: VideoEncoderInit) {}
    configure(settings: VideoEncoderConfig) {
      selected = settings;
    }
    encode() {}
    async flush() {
      for (const chunk of chunks) {
        this.init.output(chunk, {
          decoderConfig: {
            codec: "avc1.42e02a",
            codedWidth: config.width,
            codedHeight: config.height,
            description: new Uint8Array([1, 66, 224, 42, 255, 225, 0, 1, 103, 1, 0, 1, 104]),
          },
        });
      }
    }
    close() {}
  }

  Object.defineProperties(globalThis, {
    VideoEncoder: { configurable: true, value: Encoder },
    EncodedVideoChunk: { configurable: true, value: Chunk },
    OffscreenCanvas: { configurable: true, value: EventTarget },
    VideoFrame: {
      configurable: true,
      value: class {
        close() {}
      },
    },
  });

  try {
    const profile = await probeGpuProfile(config);
    expect(profile).toMatch(/^[0-9a-f]{64}$/);
    expect(releases).toBe(1);
    await expect(probeGpuProfile({ ...config, width: 8194 })).rejects.toThrow("texture limits");
    expect(releases).toBe(2);
    adapterInfo.architecture = "apple-m3";
    expect(await probeGpuProfile(config)).not.toBe(profile);
    adapterInfo.architecture = "apple-m2";
    expect(await probeGpuProfile({ ...config, hardwareAcceleration: "prefer-software" })).not.toBe(
      profile,
    );
    await expect(exportSegment(2)).rejects.toThrow("AVC encoder dropped frames");
    expect(selected).toMatchObject({ codec: "avc1.42e02a", latencyMode: "quality" });
    chunks = [new Chunk(16667), new Chunk(0)];
    await expect(exportSegment(2, "avc1.64002a")).rejects.toThrow("dropped or reordered frame 0");
    expect(selected?.codec).toBe("avc1.64002a");
    chunks = [new Chunk(0, "delta")];
    await expect(exportSegment(1)).rejects.toThrow("initial key frame");
    chunks = [new Chunk(0, "key", 32 * 1024 * 1024 + 1)];
    await expect(exportSegment(1)).rejects.toThrow(
      new RangeError("GPU segment exceeds the upload limit."),
    );
    chunks = [new Chunk(0)];
    expect((await exportSegment(1)).stats.profile).toBe(profile);
    chunks.push(new Chunk(16667, "delta"));
    expect((await exportSegment(2)).stats.profile).toBe(profile);
  } finally {
    for (const key of [
      "VideoEncoder",
      "EncodedVideoChunk",
      "OffscreenCanvas",
      "VideoFrame",
    ] as const) {
      const descriptor = previous[key];

      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("cancel rejects before GPU startup completes and releases the late device", async () => {
  const pending = Promise.withResolvers<GpuVideoExporter>();
  using create = spyOn(GpuVideoExporter, "create").mockReturnValue(pending.promise);
  const controller = new AbortController();
  const result = render([], controller.signal);
  controller.abort(new Error("canceled"));
  const released = Promise.withResolvers<void>();

  try {
    expect(create).toHaveBeenCalledTimes(1);
    const observed = result.catch((error: Error) => error.message);
    const nextTurn = new Promise<string>((resolve) => setImmediate(() => resolve("still waiting")));
    expect(await Promise.race([observed, nextTurn])).toBe("canceled");
  } finally {
    // SAFETY: cancellation must only dispose the late exporter, never render on it.
    pending.resolve({ dispose: () => released.resolve() } as GpuVideoExporter);
  }

  await released.promise;
});

test("large photos fit the GPU and repeated sources keep distinct scaled display sizes", async () => {
  const controller = new AbortController();
  const sizes: { width: number; height: number }[] = [];
  const image = { kind: "image", x: 100, y: 100, width: 200, height: 100 } as const;

  const layers: Visual[] = [
    ...["a", "b", "c"].map((id) => ({ ...image, id, src: `${id}.png` })),
    { ...image, id: "wide", src: "wide.png", fit: "contain" },
    { ...image, id: "crop", src: "wide.png", fit: "cover", toScaleY: 2 },
    { ...image, id: "zoom", src: "a.png", scaleX: 3 },
  ];

  const recorder: Pick<GpuVideoExporter, "device" | "encodeFrame" | "dispose"> = {
    // SAFETY: stop at the compositor boundary, before any browser GPU work.
    device: { limits: { maxTextureDimension2D: 8192 } } as GPUDevice,
    async encodeFrame(spec: GpuFrameSpec) {
      for (const layer of spec.layers) if (layer.kind === "bitmap") sizes.push(layer.source);
      throw new Error("captured");
    },
    dispose() {},
  };

  using create = spyOn(GpuVideoExporter, "create");
  // SAFETY: encodeFrame stops the export before it needs the real encoder or muxer.
  create.mockResolvedValue(recorder as GpuVideoExporter);

  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperties(globalThis, {
    Image: {
      configurable: true,
      value: class extends EventTarget {
        naturalWidth = 10000;
        naturalHeight = 1000;
        set src(value: string) {
          if (value) this.dispatchEvent(new Event("load"));
        }
      },
    },
    createImageBitmap: {
      configurable: true,
      value: async (blob: Blob, options?: ImageBitmapOptions) => {
        const wide = (await blob.text()) === "wide.png";

        return {
          width: options?.resizeWidth ?? (wide ? 10000 : 6000),
          height: options?.resizeHeight ?? (wide ? 1000 : 4000),
          close() {},
        };
      },
    },
  });

  try {
    await expect(render(layers, controller.signal)).rejects.toThrow("captured");

    for (const size of sizes.slice(0, 3)) expect(size).toMatchObject({ width: 200, height: 100 });
    expect(sizes[5]).toMatchObject({ width: 600, height: 100 });

    for (const { width, height } of sizes.slice(3, 5)) {
      expect(width).toBeLessThanOrEqual(8192);
      expect(width / height).toBeCloseTo(10, 0);
    }

    expect(sizes[4]?.height).toBeGreaterThanOrEqual(200);
  } finally {
    for (const key of ["createImageBitmap", "Image"] as const) {
      const descriptor = previous[key];

      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
