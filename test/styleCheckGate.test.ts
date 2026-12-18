import { expect } from "bun:test";

import { Effect, Layer, Option } from "effect";

import { defineVideo, type Composition, type Visual } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import {
  checkStyleFrames,
  chooseStyleFrame,
  styleCheckNeeded,
} from "../src/core/styleCheckStore.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";
import { testEffect } from "./effect.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("style-check-gate"), fakeAgents));

const styleSrc = (letter: string) => `history/compositions/assets/${letter.repeat(64)}.png`;

const styleFrame: StyleFrame = {
  width: 180,
  height: 320,
  background: "#101943",
  layers: [
    {
      kind: "image",
      id: "orb",
      x: 90,
      y: 160,
      width: 90,
      height: 90,
      src: styleSrc("a"),
    },
  ],
};

const plan = {
  title: "Bread",
  why: "It rises",
  shots: [
    {
      id: "shot-5",
      seconds: 3,
      sketch: "",
      visual: "Round bread",
      line: "",
      purpose: "Rise",
      frame: styleFrame,
    },
  ],
};

const orb = (width: number): Visual => ({
  kind: "box",
  id: "orb",
  x: 90,
  y: 160,
  width,
  height: 90,
  color: "#ffcc00",
});

const cut = (orbWidth: number, includeShot = true): Composition =>
  defineVideo({
    version: 1,
    output: "cut.mp4",
    width: 180,
    height: 320,
    fps: { num: 30, den: 1 },
    scenes: [
      {
        id: includeShot ? "shot-5" : "other",
        frames: 90,
        background: "#101943",
        layers: includeShot ? [orb(orbWidth)] : [],
      },
    ],
  });

const produce = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Bread" });

  const { feedback } = yield* requestEdit(item.id, {
    body: "Produce the bread",
    creative: { kind: "produce", plan },
  });

  return { item, feedback };
});

it.live("the resolve gate requires a style frame check even before any film is composed", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();

    const needed = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(needed)).toBe(true);
    expect(Option.getOrThrow(needed)).toContain("check_style_frames");

    yield* checkStyleFrames(item.id, feedback.id);

    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);
  }),
);

it.live("the resolve gate rejects a check made on an older film revision", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();

    yield* saveFilm(item, cut(90), undefined);
    yield* checkStyleFrames(item.id, feedback.id);

    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);

    const first = Option.getOrThrow(yield* liveComposition(item));

    yield* saveFilm(item, cut(140), first.revision);

    const stale = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(stale)).toBe(true);
    expect(Option.getOrThrow(stale)).toContain("changed");
    expect(Option.getOrThrow(stale)).toContain("check_style_frames");

    yield* checkStyleFrames(item.id, feedback.id);

    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);
  }),
);

it.live("the board's frame picker does not mark a stale check fresh", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();

    yield* saveFilm(item, cut(90), undefined);
    yield* checkStyleFrames(item.id, feedback.id);

    const first = Option.getOrThrow(yield* liveComposition(item));

    yield* saveFilm(item, cut(140), first.revision);

    const chosen = yield* chooseStyleFrame(item.id, {
      production: feedback.id,
      shot: "shot-5",
      frame: 10,
    });

    expect(chosen.saved?.shots[0]?.by).toBe("user");
    expect(chosen.saved?.shots[0]?.frame).toBe(10);

    const stale = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(stale)).toBe(true);
    expect(Option.getOrThrow(stale)).toContain("changed");

    const { doc } = yield* checkStyleFrames(item.id, feedback.id);

    expect(doc.shots[0]?.by).toBe("user");
    expect(doc.shots[0]?.frame).toBe(10);
    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);
  }),
);
