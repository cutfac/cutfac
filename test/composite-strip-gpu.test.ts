import { expect, spyOn, test } from "bun:test";

import { defineScene, defineVideo } from "../src/core/composition.ts";
import { GpuCompositor } from "../web/src/lib/gpu/gpu-compositor.ts";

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

test("an aborted GPU setup releases the lane and a failed retry yields only a partial strip", async () => {
  const lost = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<GpuCompositor | undefined>();
  using mocks = new DisposableStack();
  mocks.defer(replace(globalThis, "location", { search: "?api=http://cutfac.test" }));

  mocks.defer(
    replace(navigator, "gpu", {
      requestAdapter: async () => ({ requestDevice: async () => ({ lost: lost.promise }) }),
      getPreferredCanvasFormat: () => "bgra8unorm",
    }),
  );

  mocks.defer(replace(globalThis, "document", { createElement: canvas }));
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
    lost.resolve();
  }
});

test("a still slot superseding a pending video releases the attached source", async () => {
  const video = Object.assign(new EventTarget(), {
    src: "",
    pause() {},
    load() {},
    removeAttribute(name: string) {
      if (name === "src") this.src = "";
    },
  });

  using mocks = new DisposableStack();
  mocks.defer(replace(globalThis, "location", { search: "?api=http://cutfac.test" }));
  mocks.defer(replace(navigator, "gpu", undefined));

  mocks.defer(
    replace(globalThis, "document", {
      createElement: (kind: string) => (kind === "video" ? video : canvas()),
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
  const signal = new AbortController().signal;
  const pending = paint(item, clip, size, signal);
  const attached = video.src;
  const next = paint(item, still, size, signal);
  await expect(pending).rejects.toThrow();
  expect((await next).complete).toBe(true);
  expect(attached).toContain("clip.mp4");
  expect(video.src).toBe("");
});
