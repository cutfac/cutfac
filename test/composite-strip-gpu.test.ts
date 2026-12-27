import { expect, spyOn, test } from "bun:test";

import { Option } from "effect";

import { defineScene, defineVideo } from "../src/core/composition.ts";
import { GpuCompositor } from "../web/src/lib/gpu/gpu-compositor.ts";
import { PreviewPressure } from "../web/src/lib/gpu/gpu-preview-resources.ts";
import { setPreviewDemand } from "../web/src/lib/preview-priority.ts";

function replace<T>(target: Navigator | typeof globalThis, key: string, value: T) {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true });

  return () => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  };
}

const canvas = () => ({
  getContext: (kind: string) => (kind === "2d" ? { setTransform() {}, fillRect() {} } : null),
  toDataURL: () => "canvas",
});

const size = { width: 63, height: 112 };

const doc = {
  id: "item",
  dir: "item",
  assets: {},
  changes: [],
  published: false,
  revision: "one",
  film: defineVideo({
    version: 1,
    output: "out.mp4",
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    scenes: [
      defineScene({
        id: "background",
        frames: 60,
        background: "#101010",
        layers: [],
        blur: { radius: 10 },
      }),
    ],
  }),
};

function gpuStrip(mocks: DisposableStack) {
  const lost = Promise.withResolvers<void>();
  mocks.defer(() => lost.resolve());
  mocks.defer(replace(globalThis, "location", { search: "?api=http://cutfac.test" }));

  mocks.defer(
    replace(navigator, "gpu", {
      requestAdapter: async () => ({ requestDevice: async () => ({ lost: lost.promise }) }),
      getPreferredCanvasFormat: () => "bgra8unorm",
    }),
  );

  mocks.defer(replace(globalThis, "document", { createElement: canvas }));
}

test("an aborted GPU setup releases the lane and a failed retry yields only a partial strip", async () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<GpuCompositor | undefined>();
  using mocks = new DisposableStack();
  gpuStrip(mocks);
  using create = spyOn(GpuCompositor, "create");

  create
    .mockImplementationOnce(() => {
      started.resolve();

      return pending.promise;
    })
    .mockRejectedValue(new Error("GPU unavailable"));

  try {
    const { createStripPainter } = await import("../web/src/lib/strip-paint.ts");
    const { stripSlots } = await import("../web/src/lib/composite-strip.ts");
    const paint = createStripPainter();
    const slot = stripSlots(doc, undefined, size)[0];

    if (!slot) throw new Error("Missing slot");
    const controller = new AbortController();
    const first = paint(doc, slot, size, controller.signal);
    await Promise.race([started.promise, first]);
    controller.abort();
    await expect(first).rejects.toThrow("Aborted");

    const retry = await paint(doc, slot, size, new AbortController().signal);
    expect(retry).toEqual({ picture: "canvas", complete: false });

    let disposed = false;
    // SAFETY: This acquisition resolves after cancellation, so only dispose may run.
    pending.resolve({
      dispose() {
        disposed = true;
      },
    } as GpuCompositor);
    await pending.promise;
    expect(disposed).toBe(true);
  } finally {
    pending.resolve(undefined);
  }
});

test("a pressured strip releases its compositor before waiting and repaints without a target change", async () => {
  using mocks = new DisposableStack();
  gpuStrip(mocks);
  const { createStripPainter } = await import("../web/src/lib/strip-paint.ts");
  const { createCompositeStrip, stripSlots } = await import("../web/src/lib/composite-strip.ts");
  const waiting = Promise.withResolvers<() => void>();
  const changed = Promise.withResolvers<void>();
  let released = false;
  let available = false;

  const pressure = new PreviewPressure((_, repaint) => {
    waiting.resolve(repaint);
  });

  using create = spyOn(GpuCompositor, "create");
  create.mockImplementation(async ({ device }) => {
    if (!device) throw new Error("Missing shared strip device");

    const compositor: Pick<GpuCompositor, "device" | "pressure" | "renderFrame" | "dispose"> = {
      device,
      pressure,
      renderFrame: () => available,
      dispose() {
        released = true;
      },
    };

    // SAFETY: This texture-free scene uses only the shared device, frame admission and disposal.
    return compositor as GpuCompositor;
  });

  const store = createCompositeStrip(createStripPainter());
  const slots = stripSlots(doc, undefined, size).slice(0, 1);
  const target = { doc, slots, size, time: () => 0 };
  mocks.defer(store.watch(target, () => changed.resolve()));
  const repaint = await Promise.race([waiting.promise, changed.promise]);

  if (!repaint) throw new Error("A temporary GPU refusal published a fallback");
  expect(released).toBe(true);
  expect(store.frames(target)[0]).toEqual(Option.none());
  available = true;
  repaint();
  await changed.promise;
  expect(store.frames(target)[0]).toEqual(Option.some("canvas"));
});

async function videoStrip(mocks: DisposableStack) {
  const attached = Promise.withResolvers<void>();
  let loads = 0;

  const video = Object.assign(new EventTarget(), {
    src: "",
    pause() {},
    load() {},
    removeAttribute(name: string) {
      if (name === "src") this.src = "";
    },
  });

  mocks.defer(replace(globalThis, "location", { search: "?api=http://cutfac.test" }));
  mocks.defer(replace(navigator, "gpu", undefined));

  mocks.defer(
    replace(globalThis, "document", {
      createElement: (kind: string) => {
        if (kind !== "video") return canvas();
        loads++;
        attached.resolve();

        return video;
      },
    }),
  );

  const { createStripPainter } = await import("../web/src/lib/strip-paint.ts");
  const { stripSlots } = await import("../web/src/lib/composite-strip.ts");
  const paint = createStripPainter();
  const scene = { frames: 60, background: "#101010", layers: [] };

  const scenes = [
    defineScene({ ...scene, id: "clip", video: { src: "clip.mp4" } }),
    defineScene({ ...scene, id: "still" }),
  ];

  const item = {
    ...doc,
    assets: { "clip.mp4": "one" },
    film: defineVideo({ ...doc.film, scenes }),
  };

  const slots = stripSlots(item, undefined, size);
  const clip = slots[0];
  const still = slots.at(-1);

  if (!clip || !still) throw new Error("Missing strip slots");

  return { video, paint, item, clip, still, attached: attached.promise, loads: () => loads };
}

test("a concurrent still completes while the video stays attached until aborted", async () => {
  using mocks = new DisposableStack();
  const { video, paint, item, clip, still } = await videoStrip(mocks);
  const clipController = new AbortController();
  const pending = paint(item, clip, size, clipController.signal);
  expect(video.src).toContain("clip.mp4");
  expect((await paint(item, still, size, new AbortController().signal)).complete).toBe(true);
  expect(video.src).toContain("clip.mp4");
  clipController.abort();
  expect(video.src).toBe("");
  await expect(pending).rejects.toThrow("Aborted");
});

test("playhead demand detaches a pending strip decoder and unwatch prevents its restart", async () => {
  using mocks = new DisposableStack();
  const { video, paint, item, clip, attached, loads } = await videoStrip(mocks);
  const { createCompositeStrip } = await import("../web/src/lib/composite-strip.ts");
  const store = createCompositeStrip(paint);
  const owner = {};
  const target = { doc: item, slots: [clip], size, time: () => 0 };
  const unwatch = store.watch(target, () => undefined);

  try {
    await attached;
    expect(video.src).toContain("clip.mp4");
    setPreviewDemand(owner, true);
    expect(video.src).toBe("");
  } finally {
    unwatch();
    setPreviewDemand(owner, false);
  }

  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(loads()).toBe(1);
});
