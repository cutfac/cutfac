import { afterAll, beforeAll, expect, test } from "bun:test";

import { Option } from "effect";

import { defineScene, defineVideo, type Visual } from "../src/core/composition.ts";
import type { StripTarget } from "../web/src/lib/composite-strip.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import { setPreviewDemand } from "../web/src/lib/preview-priority.ts";

const size = { width: 63, height: 112 };

type Strip = typeof import("../web/src/lib/composite-strip.ts");

let stripSlots: Strip["stripSlots"],
  stripSize: Strip["stripSize"],
  createCompositeStrip: Strip["createCompositeStrip"];

const { location } = globalThis;

beforeAll(async () => {
  // The API client reads its base once for the whole run: the one test/boardServer.ts gives it.
  const board = { search: "?api=http://cutfac.test" };
  Object.assign(globalThis, { location: board });
  ({ stripSlots, stripSize, createCompositeStrip } =
    await import("../web/src/lib/composite-strip.ts"));
});

afterAll(() => {
  Object.assign(globalThis, { location });
});

const sticker: Visual = {
  kind: "image",
  id: "sticker",
  x: 540,
  y: 960,
  width: 200,
  height: 200,
  src: "sticker.png",
};

const caption: Visual = {
  kind: "text",
  id: "title",
  x: 540,
  y: 960,
  size: 48,
  color: "#ffffff",
  text: "Hello",
};

const scene = (id: string, frames: number, layers: Visual[] = []) =>
  defineScene({ id, frames, background: "#101010", layers });

const film = (scenes: ReturnType<typeof defineScene>[]) =>
  defineVideo({
    version: 1,
    output: "out.mp4",
    width: 1080,
    height: 1920,
    fps: { num: 30, den: 1 },
    scenes,
  });

const live = (
  composition: ReturnType<typeof defineVideo>,
  assets: Record<string, string> = {},
): LiveFilm => ({
  id: "news",
  dir: "items/news",
  revision: "one",
  changes: [],
  assets,
  published: false,
  film: composition,
});

const main = live(
  film([scene("first", 120, [caption]), scene("second", 120, [sticker]), scene("third", 120)]),
  { "sticker.png": "one" },
);

function editSecond(doc: LiveFilm): LiveFilm {
  return {
    ...doc,
    film: {
      ...doc.film,
      scenes: doc.film.scenes.map((current, index) =>
        index !== 1
          ? current
          : {
              ...current,
              layers: current.layers.map((layer) =>
                layer.kind === "image" ? { ...layer, x: layer.x + 10 } : layer,
              ),
            },
      ),
    },
  };
}

test("editing one scene changes only the keys of slots inside that scene", () => {
  const before = stripSlots(main, undefined, size);
  const after = stripSlots(editSecond(main), undefined, size);

  expect(before.some((slot) => slot.shot === 1)).toBe(true);
  before.forEach((slot, index) => {
    expect(after[index]?.key === slot.key).toBe(slot.shot !== 1);
  });
});

test("replacing an image asset's stamp changes only the slots of the scene that uses it", () => {
  const before = stripSlots(main, undefined, size);
  const restamped = { ...main, assets: { ...main.assets, "sticker.png": "two" } };
  const after = stripSlots(restamped, undefined, size);

  before.forEach((slot, index) => {
    expect(after[index]?.key === slot.key).toBe(slot.shot !== 1);
  });
});

test("replacing a model invalidates only the slots that use its scene", () => {
  const model: Visual = {
    kind: "scene3d",
    id: "display",
    x: 540,
    y: 960,
    width: 400,
    height: 400,
    camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
    objects: [
      { kind: "glb", id: "stand", src: "stand.glb" },
      { kind: "glb", id: "product", src: "product.glb" },
    ],
  };

  const doc = {
    ...main,
    film: {
      ...main.film,
      scenes: [scene("intro", 60), { ...scene("showcase", 60), layers: [model] }],
    },
    assets: { "stand.glb": "one", "product.glb": "one" },
  };

  const before = stripSlots(doc, undefined, size);
  const assets = { ...doc.assets, "product.glb": "two" };
  const after = stripSlots({ ...doc, assets }, undefined, size);

  before.forEach((slot, index) => {
    expect(after[index]?.key === slot.key).toBe(slot.shot !== 1);
  });
});

test("shifting a later scene keeps the keys of slots whose scene-local frame did not move", () => {
  const beforeFilm = film([scene("opening", 30), scene("closer", 60)]);
  const afterFilm = film([scene("opening", 30), scene("split", 1), scene("closer", 60)]);
  const before = stripSlots(live(beforeFilm), undefined, size);
  const after = stripSlots(live(afterFilm), undefined, size);
  let kept = 0;

  before.forEach((slot, index) => {
    const next = after[index];

    if (!next) return;
    const was = beforeFilm.scenes[slot.shot]?.id;
    const is = afterFilm.scenes[next.shot]?.id;

    if (was !== "closer" || is !== "closer") return;

    if (slot.frame === next.frame) {
      kept++;
      expect(next.key).toBe(slot.key);
    } else expect(next.key).not.toBe(slot.key);
  });

  expect(kept).toBeGreaterThan(0);
});

test("zoom maps the slots into the window", () => {
  const slots = stripSlots(main, { start: 4, end: 8 }, size);

  expect(slots.every((slot) => slot.shot === 1)).toBe(true);
  expect(slots.every((slot) => slot.frame >= 0 && slot.frame < 120)).toBe(true);
  expect(slots[0]?.frame).toBe(3);
  expect(slots.at(-1)?.frame).toBe(116);
});

test("zoomed timeline thumbnails use the clip's offset and speed at the cut", () => {
  const slots = stripSlots(
    {
      id: "clip",
      dir: "clip",
      revision: "one",
      changes: [],
      assets: { A: "1", B: "2" },
      published: false,
      film: {
        version: 1,
        output: "out.mp4",
        fps: { num: 30, den: 1 },
        width: 160,
        height: 90,
        scenes: [
          {
            id: "first",
            frames: 150,
            background: "#123456",
            layers: [],
            video: { src: "A", offset: 15, phase: 0.5 },
          },
          {
            id: "next",
            frames: 120,
            background: "#000000",
            layers: [],
            video: { src: "B", offset: 30, speed: 2, phase: 0.5 },
          },
        ],
      },
    },
    { start: 1, end: 9 },
    { width: 199, height: 112 },
  );

  expect(Option.getOrUndefined(slots[7]?.video ?? Option.none())).toEqual({
    src: "http://cutfac.test/files/clip/A?v=1",
    time: 157 / 30,
  });
  expect(Option.getOrUndefined(slots[8]?.video ?? Option.none())).toEqual({
    src: "http://cutfac.test/files/clip/B?v=2",
    time: 44 / 30,
  });
});

test("wide compositions keep their aspect when the width is capped", () => {
  const wide = defineVideo({
    version: 1,
    output: "wide.mp4",
    width: 3840,
    height: 1080,
    fps: { num: 30, den: 1 },
    scenes: [scene("only", 30)],
  });

  expect(stripSize(wide)).toEqual({ width: 224, height: 63 });
});

test("adding blur to a painted scene keeps a canvas-only fallback out of the exact cache", async () => {
  const { createStripPainter } = await import("../web/src/lib/strip-paint.ts");
  const paint = createStripPainter();
  const background = scene("background", 60);
  const doc = live(film([background]));
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const gpu = Object.getOwnPropertyDescriptor(navigator, "gpu");
  const context = { setTransform() {}, fillRect() {} };

  const canvas = {
    getContext: (kind: string) => (kind === "2d" ? context : null),
    toDataURL: () => "fallback",
  };

  Object.assign(globalThis, { document: { createElement: () => canvas } });

  try {
    Object.defineProperty(navigator, "gpu", { configurable: true, value: undefined });

    for (const shot of [background, { ...background, blur: { radius: 10 } }]) {
      const current = { ...doc, film: { ...doc.film, scenes: [shot] } };
      const slot = stripSlots(current, undefined, size)[0];

      if (!slot) throw new Error("Missing slot");
      const result = await paint(current, slot, size, new AbortController().signal);

      expect(result.complete).toBe(shot === background);
    }
  } finally {
    if (gpu) Object.defineProperty(navigator, "gpu", gpu);
    else Reflect.deleteProperty(navigator, "gpu");

    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const settle = () => tick().then(tick);

const firstSlot = (doc: LiveFilm) => stripSlots(doc, undefined, size).slice(0, 1);

const target = (doc: LiveFilm, slots: StripTarget["slots"]): StripTarget => ({
  doc,
  size,
  slots,
  time: () => 0,
});

const painted = (picture: string, complete = true) => ({ picture, complete });

test("a hung paint does not block a new target", async () => {
  let calls = 0;

  const store = createCompositeStrip(() => {
    calls++;

    return calls === 1
      ? new Promise<ReturnType<typeof painted>>(() => undefined)
      : Promise.resolve(painted("second"));
  });

  const slots = firstSlot(main);
  store.watch(target(main, slots), () => undefined);
  await settle();
  expect(calls).toBe(1);

  const next = target(main, slots);
  store.watch(next, () => undefined);
  await settle();

  expect(calls).toBe(2);
  expect(store.frames(next)[0]).toEqual(Option.some("second"));
});

test("a rejected paint is not cached and is retried on the next target", async () => {
  let attempts = 0;

  const store = createCompositeStrip(() => {
    attempts++;

    return attempts === 1
      ? Promise.reject(new Error("offline"))
      : Promise.resolve(painted("ready"));
  });

  const slots = firstSlot(main);
  const first = target(main, slots);
  store.watch(first, () => undefined);
  await settle();

  expect(attempts).toBe(1);
  expect(store.frames(first)[0]).toEqual(Option.none());

  const second = target(main, slots);
  store.watch(second, () => undefined);
  await settle();

  expect(attempts).toBe(2);
  expect(store.frames(second)[0]).toEqual(Option.some("ready"));
});

test("a partial picture shows for the current target only and retries on the next target", async () => {
  let attempts = 0;
  let finishSecond: ((result: ReturnType<typeof painted>) => void) | undefined;

  const store = createCompositeStrip(() => {
    attempts++;

    if (attempts === 1) return Promise.resolve(painted("partial", false));

    return new Promise<ReturnType<typeof painted>>((resolve) => {
      finishSecond = resolve;
    });
  });

  const slots = firstSlot(main);
  const first = target(main, slots);
  store.watch(first, () => undefined);
  await settle();

  expect(attempts).toBe(1);
  expect(store.frames(first)[0]).toEqual(Option.some("partial"));

  await settle();
  expect(attempts).toBe(1);

  const second = target(main, slots);
  store.watch(second, () => undefined);
  await settle();

  expect(attempts).toBe(2);
  expect(store.frames(second)[0]).toEqual(Option.none());

  finishSecond?.(painted("full"));
  await settle();

  expect(store.frames(second)[0]).toEqual(Option.some("full"));

  const third = target(main, slots);
  store.watch(third, () => undefined);
  await settle();

  expect(attempts).toBe(2);
  expect(store.frames(third)[0]).toEqual(Option.some("full"));
});

test("an aborted render does not cache its picture when it finishes late", async () => {
  let calls = 0;
  let finishFirst: ((result: ReturnType<typeof painted>) => void) | undefined;

  const store = createCompositeStrip(() => {
    calls++;

    if (calls === 1)
      return new Promise<ReturnType<typeof painted>>((resolve) => {
        finishFirst = resolve;
      });

    return Promise.resolve(painted("fresh"));
  });

  const original = firstSlot(main);
  const other = firstSlot({ ...main, dir: "items/other" });
  store.watch(target(main, original), () => undefined);
  await settle();
  expect(calls).toBe(1);

  const second = target(main, other);
  store.watch(second, () => undefined);
  await settle();
  expect(calls).toBe(2);

  finishFirst?.(painted("stale"));
  await settle();
  expect(store.frames(second)[0]).toEqual(Option.some("fresh"));

  const third = target(main, original);
  store.watch(third, () => undefined);
  await settle();
  expect(calls).toBe(3);
  expect(store.frames(third)[0]).toEqual(Option.some("fresh"));
});

test("a playing target starts no paint until it pauses and resumes", async () => {
  let paused = false;
  let calls = 0;

  const store = createCompositeStrip(() => {
    calls++;

    return Promise.resolve(painted("frame"));
  });

  const slots = firstSlot(main);
  const playing = { ...target(main, slots), paused: () => paused };
  store.watch(playing, () => undefined);
  await settle();
  expect(calls).toBe(0);

  paused = true;
  store.resume();
  await settle();
  expect(calls).toBe(1);
  expect(store.frames(playing)[0]).toEqual(Option.some("frame"));
});

test("playhead demand interrupts a strip and retries the same slot only after the last seek settles", async () => {
  const first = {};
  const second = {};
  const started = Promise.withResolvers<AbortSignal>();
  let attempts = 0;

  const store = createCompositeStrip((_doc, _slot, _size, signal) => {
    if (++attempts > 1) return Promise.resolve(painted("resumed"));
    started.resolve(signal);

    return new Promise<never>((_, reject) => signal.addEventListener("abort", reject));
  });

  const current = target(main, firstSlot(main));
  const unwatch = store.watch(current, () => undefined);

  try {
    const signal = await started.promise;
    setPreviewDemand(first, true);
    expect(signal.aborted).toBe(true);
    setPreviewDemand(second, true);
    setPreviewDemand(first, false);
    store.resume();
    await settle();
    expect(attempts).toBe(1);
    setPreviewDemand(second, false);
    await settle();
    expect(store.frames(current)[0]).toEqual(Option.some("resumed"));
  } finally {
    unwatch();
    setPreviewDemand(first, false);
    setPreviewDemand(second, false);
  }
});

test("frames returns the same array on repeated calls with no change", () => {
  const store = createCompositeStrip(() => Promise.resolve(painted("frame")));
  const current = target(main, firstSlot(main));
  const frames = store.frames(current);

  expect(store.frames(current)).toBe(frames);
});
