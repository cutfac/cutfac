import { afterAll, beforeAll, expect, test } from "bun:test";

import { Option } from "effect";

import { defineScene, defineVideo, type Visual } from "../src/core/composition.ts";
import { stripCache } from "../web/src/lib/composite-strip-cache.ts";
import type { PaintSlot, StripTarget } from "../web/src/lib/composite-strip.ts";
import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import { setPreviewDemand } from "../web/src/lib/preview-priority.ts";
import { doc as base } from "./previewMediaSupport.ts";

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

const scene = (id: string, frames: number, layers: Visual[] = []) =>
  defineScene({ id, frames, background: "#101010", layers });

const film = (scenes: ReturnType<typeof defineScene>[]) =>
  defineVideo({ ...base.film, width: 1080, height: 1920, scenes });

const live = (
  composition: ReturnType<typeof defineVideo>,
  assets: Record<string, string> = {},
): LiveFilm => ({
  ...base,
  assets,
  film: composition,
});

const main = live(
  film([scene("first", 120), scene("second", 120, [sticker]), scene("third", 120)]),
  { "sticker.png": "one" },
);

function storage(quota = Infinity) {
  const items = new Map<string, string>();
  const total = () => [...items.values()].reduce((sum, v) => sum + v.length, 0);

  return {
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    total,
    getItem: (key: string) => items.get(key) ?? null,
    setItem(key: string, value: string) {
      if (total() - (items.get(key)?.length ?? 0) + value.length > quota)
        throw new DOMException("full", "QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => items.delete(key),
  };
}

test("invalid strip index sweeps orphaned strips, leaving other storage intact", () => {
  const disk = storage();
  disk.setItem("cutfac.cstrip.v1:index", "{");
  disk.setItem("cutfac.cstrip.v1:item:orphan", "old");
  disk.setItem("cutfac.cstrip.v0:item:other", "old");
  disk.setItem("theme", "dark");
  expect(stripCache(disk).load("missing", "")).toEqual([]);
  expect(disk.length).toBe(1);
  expect(disk.getItem("theme")).toBe("dark");
});

test.each(["{", JSON.stringify({ owner: "", version: 0, entries: [["a", "stale"]] })])(
  "bad strip item is discarded: %s",
  (value) => {
    const disk = storage();
    disk.setItem("cutfac.cstrip.v1:index", '["a"]');
    disk.setItem("cutfac.cstrip.v1:item:a", value);
    expect(stripCache(disk).load("a", "")).toEqual([]);
    expect(disk.getItem("cutfac.cstrip.v1:item:a")).toBeNull();
  },
);

test.each([
  { count: 16, bytes: 10, quota: Infinity },
  { count: 3, bytes: 400000, quota: Infinity },
  { count: 2, bytes: 1000, quota: 2500 },
])("strip LRU evicts the least recently opened item at capacity %o", ({ count, bytes, quota }) => {
  const disk = storage(quota);
  const cache = stripCache(disk);
  const save = (id: number) => cache.save(String(id), "", [["slot", "x".repeat(bytes)]]);

  for (let i = 0; i < count; i++) save(i);
  cache.load("0", "");
  save(count);
  expect(disk.total()).toBeLessThanOrEqual(1500000);
  expect(cache.load("1", "")).toEqual([]);
  expect(cache.load("0", "")).toHaveLength(1);
  expect(cache.load(String(count), "")).toHaveLength(1);
});

test("oversized strip keeps the newest pictures and tolerates disabled storage", () => {
  const disk = storage();
  const cache = stripCache(disk);
  cache.save("a", "", [
    ["old", "x".repeat(500000)],
    ["new", "frame"],
  ]);
  expect(cache.load("a", "")).toEqual([["new", "frame"]]);
  disk.getItem = () => {
    throw new Error("disabled");
  };

  cache.save("b", "", []);
  expect(cache.load("a", "")).toEqual([]);
});

test("reopening reuses exact pictures across edits but never across owners", async () => {
  const disk = storage();

  async function reopen(doc: LiveFilm) {
    const shots: number[] = [];

    const store = createCompositeStrip(async (_, slot) => {
      shots.push(slot.shot);

      return painted("frame");
    }, disk);

    const current = target(doc, stripSlots(doc, undefined, size));
    const off = store.watch(current, () => {});
    await settle();
    expect(store.frames(current).every(Option.isSome)).toBeTrue();
    off();

    return shots;
  }

  const all = await reopen(main);
  expect(all).toHaveLength(16);
  expect(await reopen(main)).toEqual([]);
  const changed = all.filter((shot) => shot === 1);
  const scenes = [...main.film.scenes];
  scenes[1] = scene("second", 120, [{ ...sticker, x: 550 }]);
  const edited = { ...main, film: film(scenes), revision: "two" };
  expect(await reopen(edited)).toEqual(changed);
  const replaced = { ...edited, assets: { "sticker.png": "two" } };
  expect(await reopen(replaced)).toEqual(changed);
  expect(await reopen({ ...replaced, owner: "new" })).toEqual(all);
});

test("playhead demand cancels all parallel renders and releases their painter", async () => {
  const owner = {};
  const signals: AbortSignal[] = [];
  let released = false;

  const render: PaintSlot = (_doc, _slot, _size, signal) => {
    signals.push(signal);

    return new Promise<never>((_, reject) => signal.addEventListener("abort", reject));
  };

  const release = async () => {
    released = true;
  };

  const store = createCompositeStrip(Object.assign(render, { concurrency: 4, release }));
  const off = store.watch(target(main, stripSlots(main, undefined, size)), () => {});

  try {
    await tick();
    expect(signals).toHaveLength(4);
    setPreviewDemand(owner, true);
    expect(signals.every((signal) => signal.aborted)).toBeTrue();
    expect(released).toBeTrue();
  } finally {
    off();
    setPreviewDemand(owner, false);
  }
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
      ...main,
      dir: "clip",
      assets: { A: "1", B: "2" },
      film: {
        ...main.film,
        width: 160,
        height: 90,
        scenes: [
          {
            ...scene("first", 150),
            video: { src: "A", offset: 15, phase: 0.5 },
          },
          {
            ...scene("next", 120),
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
  const wide = { ...main.film, width: 3840, height: 1080 };

  expect(stripSize(wide)).toEqual({ width: 224, height: 63 });
});

test("preview interruption flushes a completed frame waiting for animation", async () => {
  const owner = {};
  const { requestAnimationFrame } = globalThis;
  const pending = Promise.withResolvers<void>();
  Object.assign(globalThis, {
    requestAnimationFrame: () => {
      pending.resolve();

      return 1;
    },
  });
  const current = target(main, stripSlots(main, undefined, size).slice(0, 3));

  const store = createCompositeStrip(async (_, slot) =>
    slot === current.slots[2] ? new Promise<never>(() => {}) : painted("ok"),
  );

  const seen: number[] = [];

  const off = store.watch(current, () =>
    seen.push(store.frames(current).filter(Option.isSome).length),
  );

  try {
    await pending.promise;
    setPreviewDemand(owner, true);
    expect(seen).toEqual([1, 2]);
  } finally {
    off();
    setPreviewDemand(owner, false);
    Object.assign(globalThis, { requestAnimationFrame });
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

test.each(["hung", "rejected"])("a %s paint is retried on the next target", async (failure) => {
  let attempts = 0;

  const store = createCompositeStrip(async () => {
    if (++attempts > 1) return painted("ready");

    if (failure === "hung") return new Promise<never>(() => {});
    throw new Error("offline");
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
  const disk = storage();
  let attempts = 0;
  const secondPaint = Promise.withResolvers<ReturnType<typeof painted>>();

  const store = createCompositeStrip(
    async () => (++attempts === 1 ? painted("partial", false) : secondPaint.promise),
    disk,
  );

  const slots = firstSlot(main);
  const first = target(main, slots);
  store.watch(first, () => undefined);
  await settle();

  expect(attempts).toBe(1);
  expect(store.frames(first)[0]).toEqual(Option.some("partial"));
  const reopened = createCompositeStrip(async () => painted("fresh"), disk);
  expect(reopened.frames(first)[0]).toEqual(Option.none());

  await settle();
  expect(attempts).toBe(1);

  const second = target(main, slots);
  store.watch(second, () => undefined);
  await settle();

  expect(attempts).toBe(2);
  expect(store.frames(second)[0]).toEqual(Option.none());

  secondPaint.resolve(painted("full"));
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
  const first = Promise.withResolvers<ReturnType<typeof painted>>();

  const store = createCompositeStrip(async () =>
    ++calls === 1 ? first.promise : painted("fresh"),
  );

  const original = firstSlot(main);
  const other = firstSlot({ ...main, dir: "items/other" });
  store.watch(target(main, original), () => undefined);
  await settle();
  expect(calls).toBe(1);

  const second = target(main, other);
  store.watch(second, () => undefined);
  await settle();
  expect(calls).toBe(2);

  first.resolve(painted("stale"));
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
