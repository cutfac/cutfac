import { expect, spyOn, test } from "bun:test";

import type { Composition, Visual } from "../src/core/composition.ts";
import { exportCompositionGpu } from "../web/src/lib/composition-gpu-export.ts";
import { GpuCompositor } from "../web/src/lib/gpu/gpu-compositor.ts";
import { GpuVideoExporter } from "../web/src/lib/gpu/gpu-export.ts";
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

const exportPair = (codec?: string) =>
  GpuVideoExporter.exportFrames(
    { width: 1920, height: 1080, fps: 60, ...(codec && { codec }) },
    2,
    () => ({ width: 1920, height: 1080, background: [0, 0, 0, 1], layers: [] }),
  );

test("offline AVC defaults to non-reordering profiles and refuses missing or reordered output", async () => {
  const previous = Object.getOwnPropertyDescriptors(globalThis);

  const device: EventTarget = Object.assign(new EventTarget(), {
    pushErrorScope() {},
    popErrorScope: async () => null,
    queue: { onSubmittedWorkDone: async () => {} },
  });

  const surface: Pick<GpuCompositor, "device" | "renderFrame" | "dispose"> = {
    // SAFETY: the encoder only needs the device's error scopes and completion fence.
    device: device as GPUDevice,
    renderFrame: () => true,
    dispose() {},
  };

  using create = spyOn(GpuCompositor, "create");
  // SAFETY: the stub replaces the whole compositor, not its internal WebGPU resources.
  create.mockResolvedValue(surface as GpuCompositor);
  let selected: VideoEncoderConfig | undefined;
  let timestamps: number[] = [];

  class Encoder {
    static async isConfigSupported() {
      return { supported: true };
    }
    constructor(private readonly init: VideoEncoderInit) {}
    configure(config: VideoEncoderConfig) {
      selected = config;
    }
    encode() {}
    async flush() {
      for (const timestamp of timestamps) {
        // SAFETY: the invalid timestamp must reject before any encoded payload is read.
        this.init.output({ timestamp } as EncodedVideoChunk);
      }
    }
    close() {}
  }

  Object.defineProperties(globalThis, {
    VideoEncoder: { configurable: true, value: Encoder },
    OffscreenCanvas: { configurable: true, value: EventTarget },
    VideoFrame: {
      configurable: true,
      value: class {
        close() {}
      },
    },
  });

  try {
    await expect(exportPair()).rejects.toThrow("AVC encoder dropped frames");
    expect(selected).toMatchObject({ codec: "avc1.42e02a", latencyMode: "quality" });
    timestamps = [16667, 0];
    await expect(exportPair("avc1.64002a")).rejects.toThrow("dropped or reordered frame 0");
    expect(selected?.codec).toBe("avc1.64002a");
  } finally {
    for (const key of ["VideoEncoder", "OffscreenCanvas", "VideoFrame"] as const) {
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
