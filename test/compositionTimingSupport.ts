import { test } from "bun:test";

import { Effect, Option } from "effect";

import {
  defineVideo,
  type Composition,
  type FrameRange,
  type Visual,
} from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { getItem, type Item } from "../src/core/items.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

export const it = testEffect(tempWorkspace());

export const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

export const loud = (x: number) => Math.abs(x) > 1000;

export const caption = (from: number, text = "A"): Visual => ({
  kind: "text",
  id: "title",
  x: 80,
  y: 45,
  color: "#ffffff",
  size: 29,
  text,
  from,
  until: from + 90,
});

export const cut = (layers: readonly Visual[], frames = 360) =>
  defineVideo({
    version: 1,
    output: "Master.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "scene", frames, background: "#141a30", layers }],
  });

export const publish = Effect.fnUntraced(function* (
  item: Item,
  film: Composition,
  range?: FrameRange,
) {
  const active = yield* getItem(item.id);
  const current = yield* liveComposition(active);
  yield* saveFilm(active, film, Option.getOrUndefined(Option.map(current, (c) => c.revision)));
  const doc = Option.getOrThrow(yield* liveComposition(active));
  const plan = yield* exportPlan(active, doc.revision, range);

  return yield* exportComposition(active, plan, () => Effect.void);
});
