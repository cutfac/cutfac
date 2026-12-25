import { expect, spyOn, test } from "bun:test";

import * as THREE from "three/webgpu";

import type { Scene } from "../src/core/composition.ts";
import { CompositionScenes } from "../web/src/lib/composition-scene3d.ts";
import { GpuCompositor } from "../web/src/lib/gpu/gpu-compositor.ts";
import { PreviewPressure, PreviewResources } from "../web/src/lib/gpu/gpu-preview-resources.ts";
import { GlbAssetCache, ModelBudget } from "../web/src/lib/gpu/gpu-scene3d-assets.ts";
import { buildMinimalTestGlb } from "../web/src/lib/gpu/gpu-scene3d-math.ts";
import type { GpuFrameSpec } from "../web/src/lib/gpu/gpu-types.ts";

const noop = () => {};

function graphics(scope: DisposableStack) {
  const uploads: number[][] = [];
  const uniforms: number[][] = [];
  const live = new Set<object>();
  const lost = Promise.withResolvers<GPUDeviceLostInfo>();
  const drained = Promise.withResolvers<void>();
  const flags = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 8 };

  class Canvas {
    constructor(
      public width: number,
      public height: number,
    ) {}

    getContext(kind: string) {
      if (kind === "webgpu")
        return {
          configure: noop,
          unconfigure: noop,
          getCurrentTexture: () => ({
            width: this.width,
            height: this.height,
            format: "bgra8unorm",
            createView: noop,
          }),
        };

      return { canvas: this, drawImage: noop };
    }
  }

  for (const [name, value] of Object.entries({
    OffscreenCanvas: Canvas,
    cancelAnimationFrame: noop,
    GPUBufferUsage: { UNIFORM: 1, COPY_DST: 2 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2 },
    GPUTextureUsage: flags,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    scope.defer(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }

  const pass = { setPipeline: noop, setBindGroup: noop, draw: noop, end: noop };
  // SAFETY: a recording device, not a native GPU. No shader or canvas actually draws.
  const device = new EventTarget() as GPUDevice;
  Object.assign(device, {
    lost: lost.promise,
    features: new Set(["core-features-and-limits"]),
    limits: { minUniformBufferOffsetAlignment: 256, maxTextureDimension2D: 8192 },
    createSampler: noop,
    createBindGroupLayout: noop,
    createBindGroup: noop,
    createShaderModule: noop,
    createRenderPipeline: noop,
    createPipelineLayout: noop,
    pushErrorScope: noop,
    popErrorScope: async () => null,
    createBuffer: ({ size }: { size: number }) => ({ size, destroy: noop }),
    createCommandEncoder: () => ({
      beginRenderPass: () => pass,
      finish: noop,
      copyTextureToTexture: noop,
    }),
    createTexture({ size }: { size: [number, number] | { width: number; height: number } }) {
      const [width, height] = Array.isArray(size) ? size : [size.width, size.height];
      const texture = { width, height, createView: noop, destroy: () => live.delete(texture) };
      live.add(texture);

      return texture;
    },
    queue: {
      submit: noop,
      copyExternalImageToTexture: (
        _: { source: CanvasImageSource },
        __: { texture: GPUTexture },
        size: number[],
      ) => uploads.push(size),
      writeBuffer: (_: GPUBuffer, __: number, data: ArrayBuffer) =>
        uniforms.push(Array.from(new Float32Array(data, 48, 4))),
      onSubmittedWorkDone: () => drained.promise,
    },
  });

  async function open(previewRole?: "comparison" | "playhead" | "strip", cacheMiB = 12) {
    const compositor = await GpuCompositor.create({
      device,
      canvas: new OffscreenCanvas(1, 1),
      format: "bgra8unorm",
      textureBudgetBytes: cacheMiB * 1024 * 1024,
      ...(previewRole && { previewRole }),
    });

    if (!compositor) throw new Error("Expected a compositor");
    scope.defer(() => compositor.dispose());

    return compositor;
  }

  return { open, live, uploads, uniforms, drained, device };
}

const video: GpuFrameSpec = {
  width: 3840,
  height: 2160,
  background: [0, 0, 0, 1],
  layers: [
    {
      kind: "video",
      colorConversion: "canvas",
      // SAFETY: only display geometry is read; a real draw would reject this frame.
      source: { displayWidth: 3840, displayHeight: 2160 } as VideoFrame,
      transform: { x: 0, y: 0, width: 3840, height: 2160 },
      fit: "cover",
    },
  ],
};

function bitmaps(side: number, ...keys: string[]): GpuFrameSpec {
  return {
    ...video,
    layers: keys.map((cacheKey) => ({
      kind: "bitmap",
      cacheKey,
      // SAFETY: no data is allocated on the recording device.
      source: { width: side, height: side } as ImageBitmap,
      transform: { x: 0, y: 0, width: 3840, height: 2160 },
    })),
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a UHD comparison reuses a display-sized conversion upload; export still samples the original", async () => {
  using scope = new DisposableStack();
  const { open, uploads, live } = graphics(scope);
  const pane = await open("comparison");
  const full = await open();

  expect(pane.renderFrame(video, 704, 396)).toBeTrue();
  const first = [...live];
  expect(pane.renderFrame(video, 704, 396)).toBeTrue();
  expect(full.renderFrame(video, 704, 396)).toBeTrue();
  expect(uploads).toEqual([
    [704, 396],
    [704, 396],
    [3840, 2160],
  ]);
  expect(first).toHaveLength(1);
  expect(live.has(first[0]!)).toBeTrue();
  pane.dispose();
  expect(live.size).toBe(0);
});

test("cover crops by oriented display aspect, not coded pixels or the rounded upload size", async () => {
  using scope = new DisposableStack();
  const { open, uploads, uniforms } = graphics(scope);
  const pane = await open("comparison");

  const frame: GpuFrameSpec = {
    ...video,
    layers: [
      {
        kind: "video",
        colorConversion: "canvas",
        // SAFETY: the mock canvas only needs this portrait frame's display geometry.
        source: {
          displayWidth: 1080,
          displayHeight: 1920,
          codedWidth: 2048,
          codedHeight: 1080,
        } as VideoFrame,
        transform: { x: 0, y: 0, width: 3840, height: 2160 },
        fit: "cover",
      },
    ],
  };

  expect(pane.renderFrame(frame, 704, 396)).toBeTrue();
  expect(uploads).toEqual([[704, 1252]]);
  expect(uniforms).toEqual([[0, 0.341796875, 1, 0.658203125]]);
});

test("a preview that keeps drawing without video or effects releases the old intermediates", async () => {
  using scope = new DisposableStack();
  const { open, live } = graphics(scope);
  const pane = await open("playhead");
  const blurred = { ...video, postFx: { blur: { radius: 14 } } };
  expect(pane.renderFrame(blurred, 704, 396)).toBeTrue();
  expect(live.size).toBeGreaterThan(1);
  expect(pane.renderFrame({ ...video, layers: [] }, 704, 396)).toBeTrue();
  expect(live.size).toBe(0);
});

test("3D preview scales its output, not its logical camera, and default rendering stays full size", async () => {
  using scope = new DisposableStack();
  const { device, live } = graphics(scope);
  const ratios: number[] = [];
  using draw = spyOn(THREE.WebGPURenderer.prototype, "render");
  draw.mockImplementation((_, camera) => {
    if (camera instanceof THREE.PerspectiveCamera) ratios.push(camera.aspect);
  });

  const scene: Scene = {
    id: "panel",
    frames: 1,
    background: "#000000",
    layers: [
      {
        kind: "scene3d",
        id: "view",
        x: 0,
        y: 0,
        width: 541,
        height: 719,
        environment: "none",
        camera: { position: [0, 0, 4], target: [0, 0, 0], fov: 45 },
        objects: [],
      },
    ],
  };

  const sizes: number[][] = [];

  for (const scenes of [new CompositionScenes("comparison"), new CompositionScenes()]) {
    try {
      const map = await scenes.render(
        device,
        scene,
        0,
        { num: 30, den: 1 },
        String,
        undefined,
        0.25,
      );

      const texture = map.get("view")!;
      sizes.push([texture.width, texture.height]);
    } finally {
      await scenes.dispose();
    }
  }

  expect(sizes).toEqual([
    [135, 180],
    [541, 719],
  ]);
  expect(ratios).toEqual([541 / 719, 541 / 719]);
  expect(live.size).toBe(0);
});

test("strip uploads cannot displace a playhead or reuse bytes awaiting a queue fence", async () => {
  using scope = new DisposableStack();
  const { open, live, drained } = graphics(scope);
  const playhead = await open("playhead", 160);
  const strip = await open("strip", 160);
  const frame = bitmaps(4096, "left", "right");

  expect(playhead.renderFrame(frame)).toBeTrue();
  const first = [...live];
  expect(strip.renderFrame(frame)).toBeFalse();
  expect(first.every((texture) => live.has(texture))).toBeTrue();
  const blocked = strip.pressure;

  if (!blocked) throw new Error("Expected recoverable preview pressure");
  const canceled = new AbortController();
  const ready = Promise.withResolvers<void>();
  let repaints = 0;
  blocked.onAvailable(canceled.signal, () => repaints++);
  canceled.abort();
  blocked.onAvailable(new AbortController().signal, () => {
    repaints++;
    ready.resolve();
  });
  playhead.dispose();
  await Promise.resolve();
  expect(repaints).toBe(0);
  drained.resolve();
  await ready.promise;
  expect(repaints).toBe(1);
  expect(strip.renderFrame(frame)).toBeTrue();
  expect(strip.pressure).toBeUndefined();
});

test("a frame larger than the shared budget even alone fails instead of waking forever", async () => {
  using scope = new DisposableStack();
  const { open, drained } = graphics(scope);
  drained.resolve();
  const pane = await open("playhead", 512);
  const frame = bitmaps(4096, "a", "b", "c", "d");

  expect(pane.renderFrame(bitmaps(4096, "a", "b"))).toBeTrue();
  let rendered = pane.renderFrame(frame);
  let wakes = 0;

  for (let blocked = pane.pressure; blocked && wakes < 8; blocked = pane.pressure) {
    const wake = Promise.withResolvers<void>();
    blocked.onAvailable(new AbortController().signal, wake.resolve);
    await wake.promise;
    wakes++;
    rendered = pane.renderFrame(frame);
  }

  expect(rendered).toBeFalse();
  expect(pane.pressure).toBeUndefined();
  expect(wakes).toBeLessThanOrEqual(1);
});

test("a frame over the budget drops its partial uploads at once without touching neighbours", async () => {
  using scope = new DisposableStack();
  const { open, live, drained } = graphics(scope);
  drained.resolve();
  const pane = await open("comparison", 512);
  const playhead = await open("playhead", 72);

  expect(pane.renderFrame(bitmaps(256, "badge"), 704, 396)).toBeTrue();
  const kept = [...live];
  expect(playhead.renderFrame(bitmaps(4096, "a", "b", "c", "d"))).toBeFalse();
  expect(playhead.pressure).toBeUndefined();
  expect([...live]).toEqual(kept);
  await tick();
  expect(pane.renderFrame(bitmaps(4096, "e", "f", "g"))).toBeTrue();
  expect(playhead.renderFrame(bitmaps(256, "badge"), 704, 396)).toBeTrue();
});

test("a comparison recycles its own cached uploads beside a busy playhead without waiting for it", async () => {
  using scope = new DisposableStack();
  const { open, live, drained } = graphics(scope);
  const playhead = await open("playhead");
  const pane = await open("comparison", 160);

  expect(playhead.renderFrame(bitmaps(256, "badge"), 704, 396)).toBeTrue();
  const held = [...live];
  expect(pane.renderFrame(bitmaps(4096, "a", "b"))).toBeTrue();
  const next = bitmaps(4096, "c", "d");
  expect(pane.renderFrame(next)).toBeFalse();
  const blocked = pane.pressure;

  if (!blocked) throw new Error("Expected recoverable preview pressure");
  let wakes = 0;
  blocked.onAvailable(new AbortController().signal, () => wakes++);
  drained.resolve();
  await tick();
  expect(wakes).toBe(1);
  expect(held.every((texture) => live.has(texture))).toBeTrue();
  expect(pane.renderFrame(next)).toBeTrue();
});

test("a model parse and its live reservation are shared across panes until retirement", async () => {
  using scope = new DisposableStack();
  const { device, drained } = graphics(scope);

  // Three doesn't materialize this unreferenced accessor, but admission must charge 256 MiB.
  const data = new TextEncoder().encode(`{
    "asset":{"version":"2.0"},"scenes":[{}],
    "accessors":[{"count":16777216,"componentType":5126,"type":"VEC4"}]
  }`);

  const model = { kind: "glb", id: "model", data } as const;
  const main = new PreviewResources(device, "playhead", () => first.dispose());
  const pane = new PreviewResources(device, "comparison", () => second.dispose());
  const first = new GlbAssetCache(new ModelBudget(main));
  const second = new GlbAssetCache(new ModelBudget(pane));
  main.begin();
  pane.begin();

  try {
    const pending = first.sync(model);
    await expect(second.sync({ ...model, data: buildMinimalTestGlb() })).rejects.toBeInstanceOf(
      PreviewPressure,
    );
    await pending;
    await expect(second.sync(model)).rejects.toBeInstanceOf(PreviewPressure);
    await expect(second.sync({ ...model, data: new Uint8Array(16) })).rejects.toThrow(
      "self-contained",
    );
    main.end();
    await main.release();
    await expect(second.sync(model)).rejects.toBeInstanceOf(PreviewPressure);
    drained.resolve();
    await drained.promise;
    await expect(second.sync(model)).resolves.toBeDefined();
  } finally {
    pane.end();
    await Promise.all([main.release(), pane.release()]);
  }
});

test("playhead waits for an evicting pane without also dropping the next pane or a recording", async () => {
  using scope = new DisposableStack();
  const { device, drained } = graphics(scope);
  const disposing = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const dropped: string[] = [];
  const bytes = 72 * 1024 * 1024;

  function pane(name: string, pending = false) {
    const owner = new PreviewResources(device, "comparison", async () => {
      dropped.push(name);

      if (name === "old") await disposing.promise;
      retire();
    });

    owner.begin();
    const retire = owner.reserve("scene", bytes);

    if (!pending) owner.end();

    return owner;
  }

  const recording = pane("recording", true);
  const old = pane("old");
  const next = pane("next");
  const playhead = new PreviewResources(device, "playhead", noop);
  playhead.begin();

  try {
    try {
      playhead.reserve("scene", bytes);
      throw new Error("Should have deferred an over-budget allocation");
    } catch (error) {
      if (!(error instanceof PreviewPressure)) throw error;
      error.onAvailable(new AbortController().signal, ready.resolve);
    }

    await Promise.resolve();
    expect(dropped).toEqual(["old"]);
    disposing.resolve();
    await old.release();
    drained.resolve();
    await ready.promise;
    const release = playhead.reserve("scene", bytes);
    expect(dropped).toEqual(["old"]);
    release();
  } finally {
    disposing.resolve();
    recording.end();
    playhead.end();
    await Promise.all([old.release(), next.release(), playhead.release(), recording.release()]);
  }
});
