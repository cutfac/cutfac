import { expect, spyOn, test } from "bun:test";

import { placement, type Scene, type Visual } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import {
  buildCompositionGpuFrame,
  CompositionGpuSurface,
  type CompositionPaintInput,
} from "../web/src/lib/composition-gpu.ts";
import { loadBitmap } from "../web/src/lib/composition-images.ts";
import { CompositionScenes } from "../web/src/lib/composition-scene3d.ts";
import {
  applyAffine2D,
  computeAffine2D,
  computeFitTransform,
} from "../web/src/lib/gpu/gpu-math.ts";
import { PreviewPressure } from "../web/src/lib/gpu/gpu-preview-resources.ts";
import { planPaintWindow } from "../web/src/lib/playback-window.ts";

const panel = { x: 100, y: 100, width: 120, height: 80 };

const model = {
  ...panel,
  id: "figure",
  kind: "scene3d",
  from: 1,
  until: 3,
  camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
  objects: [{ kind: "glb", id: "toy", src: "toy.glb" }],
} as const satisfies Visual;

// SAFETY: these are opaque handles; the adapter forwards them to the compositor.
const { bitmap, texture } = { bitmap: {} as ImageBitmap, texture: {} as GPUTexture };

function paint(scene: Scene, frame: number): CompositionPaintInput {
  return {
    width: 320,
    height: 180,
    pixelWidth: 160,
    pixelHeight: 90,
    scene,
    frame,
    fade: 1,
    layers: scene.layers.map((layer) => ({
      layer,
      span: placement(layer, scene.frames),
      asset:
        layer.kind === "image" || layer.kind === "text"
          ? { key: layer.id, url: layer.id, width: 120, height: 80 }
          : undefined,
    })),
    getBitmap: () => bitmap,
  };
}

const base = { id: "intro", frames: 5, background: "#000000" };

test("only a visible 3D layer needs a texture, and a missing one fails the whole frame", () => {
  const scene = { ...base, layers: [model, { ...model, id: "hidden", opacity: 0 }] };
  expect(buildCompositionGpuFrame(paint(scene, 0)).layers).toHaveLength(0);
  expect(() => buildCompositionGpuFrame(paint(scene, 1))).toThrow("figure");
  expect(() => buildCompositionGpuFrame({ ...paint(scene, 1), layers: [] })).toThrow("figure");
  expect(buildCompositionGpuFrame(paint(scene, 3)).layers).toHaveLength(0);

  const frame = buildCompositionGpuFrame({
    ...paint(scene, 2),
    textures: new Map([["figure", texture]]),
  });

  expect(frame.layers).toHaveLength(1);
  expect(frame.layers[0]).toMatchObject({ kind: "texture", texture });
});

test("scene effects and a styled box share one ordered pass with the model, image and caption", () => {
  const scene: Scene = {
    ...base,
    grade: { exposure: 1, saturation: 0.75 },
    blur: { radius: 4 },
    layers: [
      {
        ...panel,
        kind: "box",
        id: "panel",
        color: "#ff0000",
        gradient: { to: "#0000ff", angle: 90 },
        border: { color: "#00ff00", width: 3 },
        radius: 6,
        shadow: { color: "#000000", blur: 8, offsetY: 2, opacity: 0.4 },
        toRotation: 180,
        toScaleX: 3,
        anchorX: 0,
      },
      model,
      { ...panel, kind: "image", id: "photo", src: "photo.png", fit: "cover", radius: 7 },
      {
        kind: "text",
        id: "caption",
        x: 160,
        y: 90,
        text: "Hi",
        size: 20,
        color: "#ffffff",
        scaleY: 2,
      },
      { ...panel, kind: "box", id: "late", from: 3, color: "#ffffff" },
    ],
  };

  const frame = buildCompositionGpuFrame({
    ...paint(scene, 2),
    textures: new Map([["figure", texture]]),
    fade: 0.5,
  });

  expect(frame.postFx).toEqual({
    grade: { exposure: 1, saturation: 0.75 },
    blur: { radius: 4 },
    fade: 0.5,
  });
  expect(frame.layers).toMatchObject([
    {
      kind: "rect",
      transform: { x: 40, y: 60, rotation: Math.PI / 2, anchorX: 0, scaleX: 2 },
      cornerRadius: 6,
      gradient: { startColor: [1, 0, 0, 1], endColor: [0, 0, 1, 1], angleRad: Math.PI / 2 },
      border: { color: [0, 1, 0, 1], width: 3 },
      shadow: { color: [0, 0, 0, 0.4], blur: 8, offsetX: 0, offsetY: 2 },
    },
    { kind: "texture", texture, transform: { x: 40, y: 60, width: 120, height: 80 } },
    { kind: "bitmap", source: bitmap, cacheKey: "photo", fit: "cover", cornerRadius: 7 },
    { kind: "bitmap", cacheKey: "caption", transform: { x: 0, y: 72, width: 320, scaleY: 2 } },
  ]);
});

test("letterboxing does not move an image's rotation pivot from the layer onto the inset image", () => {
  const fitted = computeFitTransform(
    200,
    100,
    { x: 10, y: 20, width: 100, height: 100, anchorX: 0, anchorY: 0, rotation: Math.PI / 2 },
    "contain",
  );

  const [x, y] = applyAffine2D(computeAffine2D(fitted), 0, 0);
  expect(x).toBeCloseTo(-15);
  expect(y).toBeCloseTo(20);
});

test("fitted photos stay within the decode budget and a canceled bitmap closes before delivery", async () => {
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  using network = spyOn(globalThis, "fetch");

  const request = {
    key: "wide",
    url: "data:image/png,wide",
    width: 200,
    height: 200,
    preserveAspect: true,
  };

  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let closed = 0;
  let decoding = 0;
  let peak = 0;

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
      value: async (_blob: Blob, options?: ImageBitmapOptions) => {
        const width = options?.resizeWidth ?? 10000;
        const height = options?.resizeHeight ?? 1000;
        decoding += width * height;
        peak = Math.max(peak, decoding);
        started.resolve();
        await finish.promise;
        decoding -= width * height;

        return { width, height, close: () => closed++ };
      },
    },
  });

  try {
    const stale = loadBitmap(request.url, controller.signal, request);
    await started.promise;
    const queued = new AbortController();

    const skipped = loadBitmap("data:image/png,skipped", queued.signal, request).catch(
      (error) => error,
    );

    queued.abort(new Error("dropped from queue"));
    expect(network).toHaveBeenCalledTimes(1);
    expect(await skipped).toEqual(queued.signal.reason);
    controller.abort(new Error("superseded"));
    const current = loadBitmap(request.url, new AbortController().signal, request);
    finish.resolve();
    await expect(stale).rejects.toThrow("superseded");
    const result = await current;
    expect(closed).toBe(1);
    expect(peak).toBeLessThanOrEqual(request.width * request.height);
    expect(result.width / result.height).toBeCloseTo(10, 1);
    expect(result.width).toBeGreaterThanOrEqual(request.width);
    result.close();
    expect(closed).toBe(2);
  } finally {
    finish.resolve();

    for (const key of ["createImageBitmap", "Image"] as const) {
      const descriptor = previous[key];

      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("slow 3D playback presents complete pictures, but a seek discards pending pictures and errors", async () => {
  const { location } = globalThis;
  Object.assign(globalThis, { location: { search: "?api=http://cutfac.test" } });
  const { CompositionPreviewPaint } = await import("../web/src/lib/composition-preview-paint.ts");
  const { plan } = await import("../web/src/lib/composition-paint.ts");
  Object.assign(globalThis, { location });

  const scene = { ...base, layers: [{ ...model, from: 0, until: 5 }] };

  const doc: LiveFilm = {
    id: "sample",
    dir: "sample",
    revision: "one",
    changes: [],
    assets: { "toy.glb": "one" },
    published: false,
    film: {
      version: 1,
      output: "out.mp4",
      width: 320,
      height: 180,
      fps: { num: 30, den: 1 },
      scenes: [scene],
    },
  };

  const shot = plan(doc, 1, 4096)[0]!;
  const view = planPaintWindow(shot, undefined, 0, false).window;

  const jobs: (ReturnType<typeof Promise.withResolvers<ReadonlyMap<string, GPUTexture>>> & {
    frame: number;
    signal: AbortSignal | undefined;
  })[] = [];

  const displayed: number[] = [];
  const textures = new Map([["figure", texture]]);
  let closed = 0;
  let repaints = 0;
  let playhead = 0;
  let repaintPaused = false;
  let afterRetry: (() => void) | undefined;
  let compositorReady = true;
  let pressure: PreviewPressure | undefined;

  // SAFETY: the surface is replaced below. Only the playback snapshot's clone and close run.
  const video = {
    clone: () =>
      ({
        close() {
          closed++;
        },
      }) as VideoFrame,
  } as VideoFrame;

  // SAFETY: only the stub surface receives this handle; a real canvas draw would fail the test.
  const canvas = {} as HTMLCanvasElement;

  const painter = new CompositionPreviewPaint(canvas, 4096, () => {
    repaints++;

    if (repaintPaused) present(playhead, false);
    afterRetry?.();
  });

  const present = (frame: number, playing = true) => {
    playhead = frame;
    painter.select(view, frame, playing, playing);

    return painter.render(doc, { ...paint(scene, frame), video }, () => {});
  };

  const surface = CompositionGpuSurface.prototype;
  const before = Object.getOwnPropertyDescriptors(surface);

  expect(present(0, false)).toBeFalse();
  expect(painter.failure).toBe("gpuUnavailable");

  const render = spyOn(CompositionScenes.prototype, "render").mockImplementation(
    (_device, _scene, frame, _fps, _url, signal) => {
      const job = Promise.withResolvers<ReadonlyMap<string, GPUTexture>>();
      jobs.push({ ...job, frame, signal });

      return job.promise;
    },
  );

  Object.defineProperties(surface, {
    device: { configurable: true, value: {} },
    backend: { configurable: true, value: "webgpu" },
    pressure: { configurable: true, get: () => pressure },
    render: {
      configurable: true,
      value(input: CompositionPaintInput) {
        if (pressure || !compositorReady || input.textures?.get("figure") !== texture) return false;
        displayed.push(input.frame);

        return true;
      },
    },
  });

  try {
    expect(present(0)).toBeFalse();
    expect(present(1)).toBeFalse();
    expect(present(2)).toBeFalse();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.signal?.aborted).toBeFalse();
    jobs[0]!.resolve(textures);
    await jobs[0]!.promise;
    expect(displayed).toEqual([0]);
    expect(closed).toBe(1);
    expect(repaints).toBe(1);
    expect(present(2)).toBeFalse();
    expect(present(3, false)).toBeFalse();
    expect(closed).toBe(2);
    jobs[1]!.resolve(textures);
    await jobs[1]!.promise;
    expect(displayed).toEqual([0]);
    expect(closed).toBe(2);
    expect(present(3, false)).toBeFalse();
    expect(present(1, false)).toBeFalse();
    expect(present(4, false)).toBeFalse();
    expect(jobs[2]!.signal?.aborted).toBeTrue();
    expect(jobs).toHaveLength(3);
    repaintPaused = true;
    jobs[2]!.reject(new Error("stale model"));
    await jobs[2]!.promise.catch(() => {});
    repaintPaused = false;
    expect(painter.failed).toBeFalse();
    expect(jobs[3]!.frame).toBe(4);
    expect(present(4, false)).toBeFalse();
    jobs[3]!.resolve(textures);
    await jobs[3]!.promise;
    compositorReady = false;
    expect(present(4, false)).toBeFalse();
    expect(painter.failure).toBe("gpuError");
    compositorReady = true;
    expect(present(4, false)).toBeFalse();
    painter.sourceReady();
    expect(present(4, false)).toBeTrue();
    expect(displayed).toEqual([0, 4]);
    expect(present(0, false)).toBeFalse();
    jobs[4]!.reject(new Error("unavailable model"));
    await jobs[4]!.promise.catch(() => {});
    expect(painter.failure).toBe("scene3dError");
    painter.sourceReady();
    expect(present(0, false)).toBeFalse();
    expect(jobs).toHaveLength(5);
    const released = Promise.withResolvers<void>();
    afterRetry = released.resolve;
    painter.retry();
    await released.promise;
    expect(painter.failed).toBeFalse();
    afterRetry = undefined;

    const waiters: { signal: AbortSignal; wake: () => void }[] = [];

    const busy = new PreviewPressure((signal, wake) => {
      waiters.push({ signal, wake });
    });

    expect(present(3, false)).toBeFalse();
    jobs[5]!.reject(busy);
    await jobs[5]!.promise.catch(() => {});
    expect(painter.failure).toBeUndefined();
    expect(present(3, false)).toBeFalse();
    expect(jobs).toHaveLength(6);
    expect(waiters).toHaveLength(1);
    repaintPaused = true;
    waiters[0]!.wake();
    expect(jobs[6]!.frame).toBe(3);
    pressure = busy;
    jobs[6]!.resolve(textures);
    await jobs[6]!.promise;
    expect(painter.failure).toBeUndefined();
    expect(waiters).toHaveLength(2);
    expect(displayed).toEqual([0, 4]);
    pressure = undefined;
    expect(present(2, false)).toBeFalse();
    expect(waiters[1]!.signal.aborted).toBeTrue();
    const resumed = repaints;
    waiters[1]!.wake();
    expect(repaints).toBe(resumed);
    jobs[7]!.resolve(textures);
    await jobs[7]!.promise;
    expect(displayed).toEqual([0, 4, 2]);
    repaintPaused = false;
    expect(present(0)).toBeFalse();
    painter.dispose();
    expect(closed).toBe(3);
    const atDisposal = repaints;
    jobs[8]!.resolve(textures);
    await jobs[8]!.promise;
    expect(repaints).toBe(atDisposal);
    expect(displayed).toEqual([0, 4, 2]);
  } finally {
    painter.dispose();
    render.mockRestore();
    Object.defineProperties(surface, before);
  }
});
