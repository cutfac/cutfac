import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { defineScene, defineVideo, type Visual } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import { loadBitmap, PREVIEW_BYTES } from "../web/src/lib/composition-images.ts";
import { posterKey } from "../web/src/lib/composition-poster.ts";

let plan: typeof import("../web/src/lib/composition-paint.ts").plan;

function installBitmaps(stack: DisposableStack) {
  const before = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  stack.defer(() => {
    if (before) Object.defineProperty(globalThis, "createImageBitmap", before);
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  });
  Object.assign(globalThis, {
    createImageBitmap: async (_: Blob, options: ImageBitmapOptions) => ({
      width: options.resizeWidth,
      height: options.resizeHeight,
      close() {},
    }),
  });
}

function captions(stack: DisposableStack, text: string) {
  installBitmaps(stack);
  const url = "/api/item/caption";

  return (width: number, signal = new AbortController().signal) =>
    loadBitmap(url, signal, {
      key: text,
      url,
      body: JSON.stringify({ text }),
      width,
      height: width / 2,
    });
}

test("stage and strip share one caption POST across sizes and position edits", async () => {
  using stack = new DisposableStack();
  installBitmaps(stack);
  const doc = fixture();
  const first = doc.film.scenes[0]!;

  const layers = first.layers.map((layer) =>
    layer.kind === "text" ? { ...layer, x: 400 } : layer,
  );

  const moved = { ...doc, film: { ...doc.film, scenes: [{ ...first, layers }] } };
  const PLAN_BYTES = 8 * 1024 * 1024;
  const stripWidth = size.width;

  const caption = (shots: ReturnType<typeof plan>) =>
    shots[0]!.layers.find(({ layer }) => layer.kind === "text")!.asset!;

  const stage = caption(plan(doc, 1, PREVIEW_BYTES));
  const strip = caption(plan(doc, stripWidth / doc.film.width, PLAN_BYTES));
  const repositioned = caption(plan(moved, 1, PREVIEW_BYTES));
  expect(stage.key).not.toBe(strip.key);
  expect(repositioned.body).not.toBe(stage.body);

  using network = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("pixels"))
    .mockResolvedValue(new Response("moved"));

  const signal = new AbortController().signal;
  const load = (asset: typeof stage) => loadBitmap(asset.url, signal, asset);
  const pictures = await Promise.all([load(stage), load(strip)]);
  expect(pictures.map((picture) => picture.width)).toEqual([doc.film.width, stripWidth]);
  expect((await load(repositioned)).width).toBe(doc.film.width);
  expect(network).toHaveBeenCalledTimes(1);
  expect(network.mock.calls[0]?.[0]).toBe("http://cutfac.test/api/item/caption");
  expect(network.mock.calls[0]?.[1]?.method).toBe("POST");
});

test.each([true, false])(
  "caption cancellation keeps only a needed POST alive (shared: %s)",
  async (shared) => {
    using stack = new DisposableStack();
    const load = captions(stack, `cancel ${shared}`);
    const pending = Promise.withResolvers<Response>();

    using network = spyOn(globalThis, "fetch")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(new Response("retry"));

    const controller = new AbortController();
    const first = load(800, controller.signal);
    const second = shared ? load(80) : undefined;
    controller.abort(new Error("gone"));
    const underlying = network.mock.calls[0]?.[1]?.signal;
    expect(underlying?.aborted).toBe(!shared);

    if (underlying?.aborted) pending.reject(underlying.reason);
    await expect(first).rejects.toThrow("gone");
    pending.resolve(new Response("pixels"));
    expect((await (second ?? load(80))).width).toBe(80);
    expect(network).toHaveBeenCalledTimes(shared ? 1 : 2);
  },
);

const { location } = globalThis;

beforeAll(async () => {
  // The API client reads its base once for the whole run: the one test/boardServer.ts gives it.
  const board = { search: "?api=http://cutfac.test" };
  Object.assign(globalThis, { location: board });
  plan = (await import("../web/src/lib/composition-paint.ts")).plan;
});

afterAll(() => {
  Object.assign(globalThis, { location });
});

class Video extends EventTarget {
  currentSrc = "";
  readyState = 0;
  videoWidth = 1920;
  videoHeight = 1080;
  duration = 10;
  get src() {
    return this.currentSrc;
  }
  set src(url: string) {
    const loaded = this.readyState > 0;
    this.currentSrc = url;
    queueMicrotask(() => {
      if (loaded) this.dispatchEvent(new Event("emptied"));
      this.readyState = 1;
      this.dispatchEvent(new Event("loadedmetadata"));
    });
  }
  set currentTime(_: number) {
    queueMicrotask(() => this.dispatchEvent(new Event("seeked")));
  }
  pause() {}
  load() {}
  removeAttribute() {
    this.currentSrc = "";
  }
}

const size = { width: 63, height: 112 };

async function painter(stack: DisposableStack) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const context = { setTransform() {}, fillRect() {}, drawImage() {} };
  const canvas = { getContext: () => context, toDataURL: () => "picture" };
  Object.assign(globalThis, {
    document: { createElement: (kind: string) => (kind === "video" ? new Video() : canvas) },
  });
  stack.defer(() => {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const { createStripPainter } = await import("../web/src/lib/strip-paint.ts");
  const { stripSlots } = await import("../web/src/lib/composite-strip.ts");
  const paint = createStripPainter();
  stack.defer(() => {
    void paint.release();
  });
  const signal = new AbortController().signal;

  return (doc: LiveFilm, count: number) =>
    Promise.all(
      stripSlots(doc, undefined, size)
        .slice(0, count)
        .map((slot) => paint(doc, slot, size, signal)),
    );
}

test("parallel strip slots stay complete when every decoder switches to another source", async () => {
  using stack = new DisposableStack();
  const render = await painter(stack);
  const doc = fixture();

  for (const src of ["a.mp4", "b.mp4"]) {
    const scene = defineScene({
      id: "clip",
      frames: 90,
      background: "#000000",
      layers: [],
      video: { src },
    });

    const results = await render(
      { ...doc, assets: { [src]: "one" }, film: { ...doc.film, scenes: [scene] } },
      4,
    );

    expect(results.map((result) => result.complete)).toEqual([true, true, true, true]);
  }
});

test("concurrent strip slots fetch and decode a shared image once", async () => {
  using stack = new DisposableStack();
  const render = await painter(stack);
  installBitmaps(stack);
  using decode = spyOn(globalThis, "createImageBitmap");

  using network = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("pixels"))
    .mockResolvedValue(new Response("duplicate"));

  const doc = fixture();
  const scene = doc.film.scenes[4]!;
  const scenes = [{ ...scene, layers: scene.layers.filter((layer) => layer.kind === "image") }];
  const results = await render({ ...doc, film: { ...doc.film, scenes } }, 2);
  expect(results.every((result) => result.complete)).toBeTrue();
  expect(network).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
});

test("adding blur to a painted scene keeps a canvas-only fallback out of the exact cache", async () => {
  using stack = new DisposableStack();
  const render = await painter(stack);
  const doc = fixture();

  const background = defineScene({
    id: "background",
    frames: 60,
    background: "#101010",
    layers: [],
  });

  const gpu = Object.getOwnPropertyDescriptor(navigator, "gpu");
  stack.defer(() => {
    if (gpu) Object.defineProperty(navigator, "gpu", gpu);
    else Reflect.deleteProperty(navigator, "gpu");
  });
  Object.defineProperty(navigator, "gpu", { configurable: true, value: undefined });

  for (const shot of [background, { ...background, blur: { radius: 10 } }]) {
    const [result] = await render({ ...doc, film: { ...doc.film, scenes: [shot] } }, 1);
    expect(result?.complete).toBe(shot === background);
  }
});

function fixture(): LiveFilm {
  const scenes = Array.from({ length: 10 }, (_, index) => {
    const layers: Visual[] = [
      {
        kind: "box",
        id: "panel",
        x: 320 + index * 40,
        y: 720,
        width: 420,
        height: 240,
        color: index % 2 === 0 ? "#d5f857" : "#e34624",
      },
      {
        kind: "text",
        id: "title",
        x: 540,
        y: 1100,
        size: 96,
        color: "#f8f5ea",
        text: `장면 ${index + 1}`,
      },
    ];

    if (index === 4)
      layers.push({
        kind: "image",
        id: "sticker",
        x: 540,
        y: 400,
        width: 240,
        height: 240,
        src: "sticker.png",
      });

    return defineScene({
      id: `scene-${String(index + 1).padStart(2, "0")}`,
      frames: 90,
      background: index % 2 === 0 ? "#101f3b" : "#f8f5ea",
      layers,
    });
  });

  const film = defineVideo({
    version: 1,
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    output: "[9x16] Paint.mp4",
    scenes,
  });

  return {
    film,
    revision: "1",
    assets: { "sticker.png": "1" },
    changes: [],
    published: true,
    id: "paint",
    dir: "paint",
  };
}

function edited(doc: LiveFilm, x: number): LiveFilm {
  return {
    ...doc,
    film: {
      ...doc.film,
      scenes: doc.film.scenes.map((scene, index) =>
        index !== 3
          ? scene
          : {
              ...scene,
              layers: scene.layers.map((layer) =>
                layer.kind === "box" && layer.id === "panel" ? { ...layer, x } : layer,
              ),
            },
      ),
    },
  };
}

test("plan reuses untouched scenes after a local edit", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);
  const next = plan(edited(doc, 777), 1, PREVIEW_BYTES, previous);
  const reused = next.filter((shot, index) => shot === previous[index]).length;

  expect(next).toHaveLength(10);
  expect(reused).toBe(9);
  expect(next[3]).not.toBe(previous[3]);

  const panel = next[3]?.layers.find(({ layer }) => layer.kind === "box" && layer.id === "panel");

  expect(panel?.layer).toMatchObject({ kind: "box", id: "panel", x: 777 });
  expect(next).toEqual(plan(edited(doc, 777), 1, PREVIEW_BYTES));
});

test("plan reuses untouched scenes after the edit returns as JSON", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);
  const copy: LiveFilm = JSON.parse(JSON.stringify(edited(doc, 777)));
  const next = plan(copy, 1, PREVIEW_BYTES, previous);
  const reused = next.filter((shot, index) => shot === previous[index]).length;

  expect(next).toHaveLength(10);
  expect(reused).toBe(9);
  expect(next[3]).not.toBe(previous[3]);

  const panel = next[3]?.layers.find(({ layer }) => layer.kind === "box" && layer.id === "panel");

  expect(panel?.layer).toMatchObject({ kind: "box", id: "panel", x: 777 });
  expect(next).toEqual(plan(copy, 1, PREVIEW_BYTES));
});

test("plan reuses scene layers by id when inserted scenes shift later shots", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);

  const film = {
    ...doc.film,
    scenes: [
      ...doc.film.scenes.slice(0, 3),
      defineScene({ id: "scene-split-a", frames: 30, background: "#101f3b", layers: [] }),
      defineScene({ id: "scene-split-b", frames: 60, background: "#101f3b", layers: [] }),
      ...doc.film.scenes.slice(3),
    ],
  };

  const next: LiveFilm = JSON.parse(JSON.stringify({ ...doc, film }));
  const planned = plan(next, 1, PREVIEW_BYTES, previous);
  const previousLayers = new Set(previous.map((shot) => shot.layers));
  const reused = planned.filter((shot) => previousLayers.has(shot.layers)).length;

  expect(planned).toHaveLength(12);
  expect(reused).toBe(10);
  expect(planned).toEqual(plan(next, 1, PREVIEW_BYTES));
});

test("plan replans only the scene whose image asset stamp changed", () => {
  const doc = fixture();
  const previous = plan(doc, 1, PREVIEW_BYTES);
  const next: LiveFilm = JSON.parse(JSON.stringify({ ...doc, assets: { "sticker.png": "2" } }));
  const planned = plan(next, 1, PREVIEW_BYTES, previous);
  const reused = planned.filter((shot, index) => shot === previous[index]).length;

  expect(reused).toBe(9);
  expect(planned[4]).not.toBe(previous[4]);
  const image = planned[4]?.layers.find(({ layer }) => layer.kind === "image");
  expect(image?.asset?.url).toContain("/sticker.png?v=2");
  expect(planned).toEqual(plan(next, 1, PREVIEW_BYTES));
});

test("same-revision edits invalidate styled plans and posters without sharing stretched rasters", () => {
  const doc = { ...fixture(), editing: true };
  const previous = plan(doc, 1, PREVIEW_BYTES);

  const next = {
    ...doc,
    film: {
      ...doc.film,
      scenes: doc.film.scenes.map((scene, index) => {
        if (index === 0) return { ...scene, grade: { exposure: 1 } };

        if (index === 1)
          return { ...scene, layers: scene.layers.map((layer) => ({ ...layer, rotation: 15 })) };

        if (index !== 4) return scene;

        return {
          ...scene,
          layers: scene.layers.map((layer) =>
            layer.kind === "image" ? { ...layer, fit: "contain" as const } : layer,
          ),
        };
      }),
    },
  };

  const updated = plan(next, 1, PREVIEW_BYTES, previous);
  expect(updated[0]?.scene.grade).toEqual({ exposure: 1 });
  expect(updated[1]?.layers[0]?.layer.rotation).toBe(15);
  expect(updated[4]?.layers[2]?.asset?.key).not.toBe(previous[4]?.layers[2]?.asset?.key);
  expect(posterKey(next, updated, 0)).not.toBe(posterKey(doc, previous, 0));
});

test("model replacements invalidate their shots, strip slots and posters without requesting a caption raster", async () => {
  const { stripSlots } = await import("../web/src/lib/composite-strip.ts");
  const original = fixture();

  const model: Visual = {
    kind: "scene3d",
    id: "toy",
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
    objects: [
      { kind: "glb", id: "stand", src: "stand.glb" },
      { kind: "glb", id: "toy", src: "toy.glb" },
    ],
  };

  const doc = {
    ...original,
    assets: { "stand.glb": "one", "toy.glb": "one" },
    film: {
      ...original.film,
      scenes: original.film.scenes.map((scene, i) =>
        i === 0 ? { ...scene, layers: [model] } : scene,
      ),
    },
  };

  const previous = plan(doc, 1, PREVIEW_BYTES);
  const next = { ...doc, assets: { ...doc.assets, "toy.glb": "two" } };
  const updated = plan(next, 1, PREVIEW_BYTES, previous);
  expect(updated[0]?.layers[0]?.asset).toBeUndefined();
  expect(updated[0]).not.toBe(previous[0]);
  expect(updated[1]).toBe(previous[1]);
  expect(posterKey(next, updated, 0)).not.toBe(posterKey(doc, previous, 0));
  const after = stripSlots(next, undefined, size);
  stripSlots(doc, undefined, size).forEach((slot, index) => {
    expect(after[index]?.key === slot.key).toBe(slot.shot !== 0);
  });
});
