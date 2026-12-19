import { expect, test } from "bun:test";

import { Effect, Option } from "effect";

import type { Scene } from "../src/core/composition.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import {
  checkStyleFrames,
  chooseStyleFrame,
  readStyleCheck,
  styleCheckNeeded,
  styleCheckView,
} from "../src/core/styleCheckStore.ts";
import { bestFrame, checkShot, frameInFilm, playsWhole } from "../src/core/styleFrameCheck.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { film, frame, image, picture, shot, styleSrc } from "./styleFrameFixtures.ts";
import { tempWorkspace } from "./support.ts";

const shot5Scene = (orbSize: number): Scene => ({
  id: "shot-5",
  frames: 90,
  background: "#101943",
  layers: [
    picture("sky", 540, 960, 1080, 1920),
    picture("dawn", 540, 960, 1080, 1920),
    picture("shop", 540, 960, 1080, 1920),
    picture("steam", 728, 851, 220, 240),
    picture("orb", 693, 725, orbSize, orbSize),
    picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
  ],
});

test("shot 5 flags orb larger than crust as resized and apart, and passes the fixed film", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const shot5 = shot("shot-5", style);
  const bad = checkShot(film([shot5Scene(720)]), shot5, 5, 89, "auto");
  const orb = bad.layers.find((layer) => layer.layer === "orb");

  expect(bad.state).toBe("differs");
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
  expect(orb?.apartFrom).toContain("crust");
  expect(orb?.actual).toEqual({ x: 693, y: 725, width: 720, height: 720 });

  const fixed = checkShot(film([shot5Scene(510)]), shot5, 5, 89, "auto");

  expect(fixed.state).toBe("matches");
  expect(fixed.layers.every((layer) => layer.issues.length === 0)).toBe(true);
});

test("a split shot with its pieces separated in the film is changed", () => {
  const style = frame([image("body", 100, 100, 200, 200)]);

  const base: Omit<Scene, "id" | "frames" | "clip"> = {
    background: "#101943",
    layers: [picture("body", 100, 100, 200, 200)],
  };

  const left: Scene = {
    ...base,
    id: "orig-left",
    frames: 45,
    clip: { id: "orig", from: 0, until: 45 },
  };

  const right: Scene = {
    ...base,
    id: "orig-right",
    frames: 45,
    clip: { id: "orig", from: 45, until: 90 },
  };

  const other: Scene = { id: "other", frames: 30, background: "#000000", layers: [] };
  const checked = checkShot(film([left, other, right]), shot("orig", style), 1, 10, "auto");
  const body = checked.layers.find((layer) => layer.layer === "body");

  expect(checked.state).toBe("changed");
  expect(body?.issues).toEqual([]);
  expect(body?.actual).toEqual({ x: 100, y: 100, width: 200, height: 200 });
});

test("a shot with its middle cut out or its split pieces reversed is not whole", () => {
  const style = frame([image("body", 100, 100, 200, 200)]);

  const base: Omit<Scene, "id" | "frames" | "clip"> = {
    background: "#101943",
    layers: [picture("body", 100, 100, 200, 200)],
  };

  const low: Scene = {
    ...base,
    id: "orig-low",
    frames: 45,
    clip: { id: "orig", from: 0, until: 45 },
  };

  const high: Scene = {
    ...base,
    id: "orig-high",
    frames: 45,
    clip: { id: "orig", from: 45, until: 90 },
  };

  const intact = film([low, high]);

  expect(playsWhole(intact, "orig")).toBe(true);
  expect(checkShot(intact, shot("orig", style), 1, 60, "auto").state).toBe("matches");

  const reversed = film([high, low]);

  expect(playsWhole(reversed, "orig")).toBe(false);
  expect(checkShot(reversed, shot("orig", style), 1, 60, "auto").state).toBe("changed");

  const cut: Scene = {
    ...base,
    id: "orig-right",
    frames: 30,
    clip: { id: "orig", from: 60, until: 90 },
  };

  const middleCut = film([{ ...low, frames: 30, clip: { id: "orig", from: 0, until: 30 } }, cut]);

  expect(playsWhole(middleCut, "orig")).toBe(false);
  expect(checkShot(middleCut, shot("orig", style), 1, 10, "auto").state).toBe("changed");
});

test("a frame outside the film clamps to the nearest present frame; an absent shot stays changed", () => {
  const style = frame([image("body", 100, 100, 200, 200)]);

  const piece: Scene = {
    id: "orig",
    frames: 30,
    background: "#101943",
    layers: [picture("body", 100, 100, 200, 200)],
    clip: { id: "orig", from: 0, until: 30 },
  };

  const trimmed = film([piece]);
  const clamped = checkShot(trimmed, shot("orig", style, 3), 1, 80, "auto");

  expect(clamped.frame).toBe(29);
  expect(clamped.state).toBe("matches");
  expect(clamped.layers[0]?.actual).toEqual({ x: 100, y: 100, width: 200, height: 200 });

  const absent = checkShot(
    film([{ id: "other", frames: 30, background: "#000000", layers: [] }]),
    shot("orig", style, 3),
    1,
    10,
    "auto",
  );

  expect(absent.frame).toBe(10);
  expect(absent.state).toBe("changed");
  expect(absent.layers[0]?.issues).toContain("missing");
});

test("frameInFilm maps planned frames into the right piece after split and retime", () => {
  const base: Omit<Scene, "id" | "frames" | "clip"> = { background: "#000000", layers: [] };
  const left: Scene = { ...base, id: "a-left", frames: 45, clip: { id: "a", from: 0, until: 45 } };

  const right: Scene = {
    ...base,
    id: "a-right",
    frames: 45,
    clip: { id: "a", from: 45, until: 90 },
  };

  const split = Option.getOrThrow(frameInFilm(film([left, right]), "a", 60));

  expect(split.scene.id).toBe("a-right");
  expect(split.local).toBe(15);
  expect(split.timeline).toBe(60);
  expect(split.seconds).toBe(2);

  const fast: Scene = { ...base, id: "a", frames: 45, clip: { id: "a", from: 0, until: 90 } };
  const retimed = film([fast]);
  const middle = Option.getOrThrow(frameInFilm(retimed, "a", 30));

  expect(middle.scene.id).toBe("a");
  expect(middle.local).toBe(15);
  expect(middle.timeline).toBe(15);
  expect(middle.seconds).toBe(0.5);

  const last = Option.getOrThrow(frameInFilm(retimed, "a", 89));

  expect(last.local).toBe(44);
});

test("bestFrame picks the middle frame where layers finish easing into place", () => {
  const style = frame([image("orb", 693, 725, 510, 510)]);

  const scene: Scene = {
    id: "move",
    frames: 60,
    background: "#101943",
    layers: [
      picture("orb", 725, 749, 510, 510, {
        toX: 693,
        toY: 725,
        easing: "easeOut",
        from: 0,
        until: 60,
      }),
    ],
  };

  expect(Option.getOrThrow(bestFrame(film([scene]), "move", style))).toBe(55);
});

test("bestFrame picks the middle of the first contiguous run of best frames", () => {
  const style = frame([image("orb", 693, 725, 510, 510)]);

  const still: Scene = {
    id: "still",
    frames: 90,
    background: "#101943",
    layers: [picture("orb", 693, 725, 510, 510)],
  };

  expect(Option.getOrThrow(bestFrame(film([still]), "still", style))).toBe(44);

  const brief: Scene = {
    id: "brief",
    frames: 2,
    background: "#101943",
    layers: [picture("orb", 693, 725, 510, 510)],
  };

  expect(Option.getOrThrow(bestFrame(film([brief]), "brief", style))).toBe(0);

  const gapped: Scene = {
    id: "gapped",
    frames: 60,
    background: "#101943",
    layers: [
      picture("orb-early", 693, 725, 510, 510, { until: 20 }),
      picture("orb-late", 693, 725, 510, 510, { from: 40 }),
    ],
  };

  expect(Option.getOrThrow(bestFrame(film([gapped]), "gapped", style))).toBe(9);

  const broken = film([
    {
      id: "broken-a",
      frames: 20,
      clip: { id: "broken", from: 0, until: 20 },
      background: "#101943",
      layers: [picture("orb", 693, 725, 510, 510)],
    },
    {
      id: "broken-b",
      frames: 20,
      clip: { id: "broken", from: 40, until: 60 },
      background: "#101943",
      layers: [picture("orb", 693, 725, 510, 510)],
    },
  ]);

  expect(Option.getOrThrow(bestFrame(broken, "broken", style))).toBe(9);

  const long: Scene = {
    id: "long",
    frames: 960,
    background: "#101943",
    layers: [picture("orb", 693, 725, 510, 510)],
  };

  expect(Option.getOrThrow(bestFrame(film([long]), "long", style))).toBe(478);

  const longer: Scene = {
    id: "longer",
    frames: 1200,
    background: "#101943",
    layers: [picture("orb", 693, 725, 510, 510)],
  };

  expect(Option.getOrThrow(bestFrame(film([longer]), "longer", style))).toBe(598);
});

test("bestFrame prefers a visible resized layer over hidden or missing frames", () => {
  const style = frame([image("orb", 10, 10, 10, 10, "a")], 180, 320);

  const hidden: Scene = {
    id: "shot-5",
    frames: 60,
    background: "#101943",
    layers: [picture("orb", 90, 160, 4096, 4096, { from: 1 })],
  };

  expect(Option.getOrThrow(bestFrame(film([hidden], 180, 320), "shot-5", style))).toBe(30);

  const tiny = frame([image("orb", 10, 10, 1, 1, "a")], 180, 320);

  const missing = film(
    [
      {
        id: "shot-5-a",
        frames: 1,
        clip: { id: "shot-5", from: 0, until: 1 },
        background: "#101943",
        layers: [picture("sky", 90, 160, 180, 320, { src: styleSrc("c") })],
      },
      {
        id: "shot-5-b",
        frames: 59,
        clip: { id: "shot-5", from: 1, until: 60 },
        background: "#101943",
        layers: [picture("orb", 90, 160, 4096, 4096)],
      },
    ],
    180,
    320,
  );

  expect(Option.getOrThrow(bestFrame(missing, "shot-5", tiny))).toBe(30);
});

const it = testEffect(tempWorkspace("style-check"));

const storeStyle = frame([image("orb", 90, 160, 90, 90)], 180, 320);

const plan = {
  title: "Bread",
  why: "It rises",
  shots: [
    {
      id: "shot-5",
      seconds: 3,
      sketch: "🍞",
      visual: "Round bread",
      line: "",
      purpose: "Rise",
      frame: storeStyle,
    },
  ],
};

it.live("choosing a representative frame saves the user's pick and later checks keep it", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Bread" });
    const ws = yield* Workspace;

    yield* ws.writeText(`${item.dir}/${storeStyle.layers[0]!.src}`, "art");

    const { feedback } = yield* requestEdit(item.id, {
      body: "Produce the bread",
      creative: { kind: "produce", plan },
    });

    const source = film(
      [
        {
          id: "shot-5",
          frames: 90,
          background: "#101943",
          layers: [picture("orb", 90, 160, 90, 90, { src: storeStyle.layers[0]!.src })],
        },
      ],
      180,
      320,
    );

    yield* saveFilm(item, source, undefined);

    const before = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(before)).toBe(true);
    expect(Option.getOrThrow(before)).toContain("check_style_frames");

    const chosen = yield* chooseStyleFrame(item.id, {
      production: feedback.id,
      shot: "shot-5",
      frame: 12,
    });

    expect(chosen.saved?.shots[0]?.by).toBe("user");
    expect(chosen.saved?.shots[0]?.frame).toBe(12);
    expect(chosen.saved?.shots[0]?.pair).toBeUndefined();

    const saved = Option.getOrThrow(yield* readStyleCheck(item, feedback.id));

    expect(saved.shots[0]?.by).toBe("user");
    expect(saved.shots[0]?.frame).toBe(12);
    expect(Option.isSome(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);

    const { dir, doc, compared } = yield* checkStyleFrames(item.id, feedback.id, {
      frames: [{ shot: "shot-5", frame: 5 }],
      notes: [{ shot: "shot-5", note: "Bread rises" }],
    });

    expect(compared).toBe(false);
    expect(doc.shots[0]?.frame).toBe(12);
    expect(doc.shots[0]?.by).toBe("user");
    expect(doc.shots[0]?.note).toBe("Bread rises");
    expect(doc.shots[0]?.pair).toBeUndefined();
    expect(doc.notes).toContain("Render the film to compare frames visually.");
    expect(dir).toContain("review/style-frames/");
    expect(dir.startsWith("/")).toBe(true);
    expect(Option.isNone(yield* styleCheckNeeded(item.id, feedback.id))).toBe(true);

    const view = yield* styleCheckView(item.id, feedback.id);

    expect(view.saved?.shots[0]?.frame).toBe(12);
    expect(view.current[0]?.frame).toBe(12);
    expect(view.current[0]?.by).toBe("user");
    expect(view.current[0]?.state).toBe("matches");
  }),
);

it.live("frame choices validate against the shot's actual frames in the live film", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Cut" });
    const ws = yield* Workspace;

    yield* ws.writeText(`${item.dir}/${storeStyle.layers[0]!.src}`, "art");

    const { feedback } = yield* requestEdit(item.id, {
      body: "Produce the bread",
      creative: { kind: "produce", plan },
    });

    const source = film(
      [
        {
          id: "shot-5",
          frames: 45,
          clip: { id: "shot-5", from: 0, until: 45 },
          background: "#101943",
          layers: [picture("orb", 90, 160, 90, 90, { src: storeStyle.layers[0]!.src })],
        },
      ],
      180,
      320,
    );

    yield* saveFilm(item, source, undefined);

    const outside = yield* Effect.flip(
      chooseStyleFrame(item.id, { production: feedback.id, shot: "shot-5", frame: 60 }),
    );

    expect(outside._tag).toBe("InvalidRequest");
    expect(outside.message).toContain("in the film");

    const called = yield* Effect.flip(
      checkStyleFrames(item.id, feedback.id, { frames: [{ shot: "shot-5", frame: 60 }] }),
    );

    expect(called._tag).toBe("InvalidRequest");
    expect(called.message).toContain("in the film");

    const chosen = yield* chooseStyleFrame(item.id, {
      production: feedback.id,
      shot: "shot-5",
      frame: 44,
    });

    expect(chosen.saved?.shots[0]?.frame).toBe(44);
  }),
);

it.live("the resolve gate blocks style frames even when the film has no matching scene yet", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Later" });
    const ws = yield* Workspace;

    yield* ws.writeText(`${item.dir}/${storeStyle.layers[0]!.src}`, "art");

    const { feedback } = yield* requestEdit(item.id, {
      body: "Produce the bread",
      creative: { kind: "produce", plan },
    });

    yield* saveFilm(
      item,
      film([
        {
          id: "other",
          frames: 30,
          background: "#101943",
          layers: [picture("orb", 90, 160, 90, 90, { src: storeStyle.layers[0]!.src })],
        },
      ]),
      undefined,
    );

    const needed = yield* styleCheckNeeded(item.id, feedback.id);

    expect(Option.isSome(needed)).toBe(true);
  }),
);
