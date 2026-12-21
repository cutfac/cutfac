import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { defineVideo, type Composition, type Visual } from "../src/core/composition.ts";
import { filmToken } from "../src/core/compositionEdits.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit } from "../src/core/edits.ts";
import { StaleRevision } from "../src/core/errors.ts";
import { NO_REVISION, ownerOf } from "../src/core/itemRevision.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { ShotCheck } from "../src/core/styleCheckSchema.ts";
import {
  checkStyleFrames,
  chooseStyleFrame,
  styleCheckNeeded,
  styleCheckView,
} from "../src/core/styleCheckStore.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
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

const CheckResult = Schema.Struct({
  shots: Schema.Array(ShotCheck),
  next: Schema.String,
});

it.live("the resolve gate requires a style frame check even before any film is composed", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();

    const needed = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(needed)).toBe(true);
    expect(Option.getOrThrow(needed)).toContain("check_style_frames");

    const chosen = yield* chooseStyleFrame(item.id, {
      production: feedback.id,
      shot: "shot-5",
      frame: 10,
    });

    expect(chosen.saved?.shots[0]?.by).toBe("user");
    expect(chosen.saved?.shots[0]?.frame).toBe(10);
    expect(Option.isSome(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);

    yield* checkStyleFrames(item.id, feedback.id);

    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);
  }),
);

it.live("a board frame pick alone does not satisfy the style frame gate", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();

    yield* saveFilm(item, cut(90), undefined);

    const chosen = yield* chooseStyleFrame(item.id, {
      production: feedback.id,
      shot: "shot-5",
      frame: 10,
    });

    expect(chosen.saved?.shots[0]?.by).toBe("user");
    expect(chosen.saved?.shots[0]?.frame).toBe(10);

    const needed = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(needed)).toBe(true);
    expect(Option.getOrThrow(needed)).toContain("check_style_frames");

    const { doc } = yield* checkStyleFrames(item.id, feedback.id);

    expect(doc.shots[0]?.by).toBe("user");
    expect(doc.shots[0]?.frame).toBe(10);
    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);
  }),
);

it.live("a board frame pick after an agent check keeps the gate satisfied", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();

    yield* saveFilm(item, cut(90), undefined);
    yield* checkStyleFrames(item.id, feedback.id);

    const chosen = yield* chooseStyleFrame(item.id, {
      production: feedback.id,
      shot: "shot-5",
      frame: 10,
    });

    expect(chosen.saved?.shots[0]?.by).toBe("user");
    expect(chosen.saved?.shots[0]?.frame).toBe(10);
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

it.live(
  "without a live film, the next text asks to compose the approved layers",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, feedback } = yield* produce();

      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);

      const result = yield* server.call(
        "check_style_frames",
        { id: item.id, feedbackId: feedback.id },
        CheckResult,
      );

      const next = result.next.toLowerCase();

      expect(result.shots[0]?.state).toBe("changed");
      expect(next).toContain("compose");
      expect(next).toContain("approved");
      expect(next).toContain("render");
      expect(result.next).toContain(feedback.id);
      expect(next).toContain("check_style_frames");
      expect(next).not.toContain("restore the scene");
      expect(next).not.toContain("one continuous part");
    }),
  30_000,
);

it.live(
  "noting an intended difference clears the fix instruction at the MCP boundary",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, feedback } = yield* produce();

      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);

      yield* saveFilm(item, cut(140), undefined);

      const result = yield* server.call(
        "check_style_frames",
        {
          id: item.id,
          feedbackId: feedback.id,
          notes: [{ shot: "shot-5", note: "Orb pulses on purpose" }],
        },
        CheckResult,
      );

      const shot = result.shots[0];

      expect(shot?.state).toBe("differs");
      expect(shot?.note).toBe("Orb pulses on purpose");
      expect(shot?.layers.find((layer) => layer.layer === "orb")?.issues).toContain("resized");
      expect(result.next).toContain("noted as intended");
      expect(result.next).not.toContain("Fix unintended differences");
    }),
  30_000,
);

it.live(
  "a changed cut is explained and a note never accepts it",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, feedback } = yield* produce();

      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);

      yield* saveFilm(item, cut(90, false), undefined);

      const result = yield* server.call(
        "check_style_frames",
        {
          id: item.id,
          feedbackId: feedback.id,
          notes: [{ shot: "shot-5", note: "Intended motion" }],
        },
        CheckResult,
      );

      const shot = result.shots[0];

      expect(shot?.state).toBe("changed");
      expect(shot?.note).toBe("Intended motion");
      expect(result.next.toLowerCase()).toContain("one continuous part");
      expect(result.next.toLowerCase()).toContain("restore the scene");
      expect(result.next).not.toContain("noted as intended");
    }),
  30_000,
);

// Regression: a frame choice the board sent late replaced the one another window made since.
it.live("a late first frame choice is refused once another window chose a frame", () =>
  Effect.gen(function* () {
    const { item, feedback } = yield* produce();
    yield* saveFilm(item, cut(90), undefined);
    const shown = yield* getItem(item.id);
    const view = yield* styleCheckView(item.id, feedback.id);
    const ifMatch = { owner: ownerOf(shown), style: view.revision, film: yield* filmToken(shown) };
    const choice = { production: feedback.id, shot: "shot-5" };

    yield* chooseStyleFrame(item.id, { ...choice, frame: 20 });
    const error = yield* Effect.flip(chooseStyleFrame(item.id, { ...choice, frame: 10 }, ifMatch));

    expect(view.revision).toBe(NO_REVISION);
    expect(error).toBeInstanceOf(StaleRevision);
    expect(error).toMatchObject({ part: "style" });
    expect((yield* styleCheckView(item.id, feedback.id)).saved?.shots[0]?.frame).toBe(20);
  }),
);
