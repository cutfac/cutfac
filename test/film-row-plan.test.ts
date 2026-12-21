import { describe, expect, test } from "bun:test";

import { Schema } from "effect";

import { sliceClip } from "../src/core/clipSlice.ts";
import { defineVideo, type Composition, type Scene } from "../src/core/composition.ts";
import { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import type { StyleCheckView } from "../src/core/styleCheckSchema.ts";
import { canvasEn } from "../web/src/i18n/canvas-en.ts";
import { canvasKo } from "../web/src/i18n/canvas-ko.ts";
import type { Production } from "../web/src/lib/cut-lineage.ts";
import { filmRowShots } from "../web/src/lib/film-row.ts";

const shot = (id: string, purpose: string): Shot => ({
  id,
  seconds: 2,
  sketch: "🌱",
  drawing: "M0 0L10 10",
  figures: [{ id, kind: "ellipse", x: 0.4, y: 0.2, w: 0.2, h: 0.5 }],
  visual: `Visual ${id}`,
  line: `Line ${id}`,
  purpose,
});

const plan = (...shots: readonly Shot[]): Concept => ({ title: "Plan", why: "Test", shots });

const scene = (id: string, frames: number, clip?: Scene["clip"], caption?: string): Scene => ({
  id,
  frames,
  background: "#000000",
  layers:
    caption === undefined
      ? []
      : [{ id: "text", kind: "text", text: caption, x: 0, y: 0, size: 40, color: "#ffffff" }],
  ...(clip !== undefined && { clip }),
});

const video = (scenes: readonly Scene[]): Composition =>
  defineVideo({
    version: 1,
    output: "Output.mp4",
    width: 180,
    height: 96,
    fps: { num: 30, den: 1 },
    scenes: [...scenes],
  });

const production = (content: Concept): Production => ({
  feedback: {
    id: "p1",
    at: "2026-01-01T00:00:00.000Z",
    author: "me",
    body: "Make",
    status: "open",
    creative: { kind: "produce", plan: content },
  },
  plan: content,
});

const checkView = (frames: Readonly<Record<string, number>>): StyleCheckView => ({
  saved: null,
  revision: "none",
  current: Object.entries(frames).map(([id, frame], index) => ({
    shot: id,
    number: index + 1,
    frame,
    by: "user",
    state: "matches",
    layers: [],
  })),
});

describe("film row plan", () => {
  test("a 9:16 film skips 15:8 sketch figures but keeps figures from a rounded portrait still", () => {
    const film = { ...video([scene("a", 30), scene("b", 30)]), width: 180, height: 320 };
    const digest = "a".repeat(64);

    const portrait: Shot = {
      ...shot("b", "Beat b"),
      still: {
        src: `history/compositions/assets/${digest}.jpg`,
        width: 304,
        height: 540,
        scene: "b",
        revision: "rev",
        digest,
        time: 1.5,
      },
    };

    const content = production(plan(shot("a", "Beat a"), portrait));
    const shots = filmRowShots(film, content);

    expect(shots[0]?.visual).toBe("Visual a");
    expect(shots.map((entry) => entry.figures)).toEqual([undefined, portrait.figures]);
  });

  test("the film row carries figures for a matched cut, not changed pieces or extra scenes", () => {
    const film = video([
      scene("a", 30),
      scene("b-one", 30, { id: "b", from: 0, until: 30 }),
      scene("loose", 30, undefined, "Hello there"),
      scene("b-two", 30, { id: "b", from: 0, until: 30 }),
    ]);

    const source = shot("a", "Beat a");
    const content = production(plan(source, shot("b", "Beat b")));

    const shots = Schema.decodeSync(FilmRowRequest.fields.shots)(
      filmRowShots(film, content, null, canvasEn.sceneName),
    );

    expect(shots.map((entry) => entry.scene)).toEqual(["a", "b-one", "loose", "b-two"]);
    expect(shots.map((entry) => entry.figures)).toEqual([
      source.figures,
      undefined,
      undefined,
      undefined,
    ]);
    expect(shots[0]).toMatchObject({
      scene: "a",
      sketch: "🌱",
      drawing: "M0 0L10 10",
      visual: "Visual a",
      line: "Line a",
      purpose: "Beat a",
      artworkFrom: "a",
    });
    expect(shots[1]).toMatchObject({
      scene: "b-one",
      visual: "Visual b",
      line: "Line b",
      purpose: "Beat b (1/2)",
    });
    expect(shots[1]?.artworkFrom).toBeUndefined();
    expect(shots[2]).toMatchObject({
      scene: "loose",
      sketch: "",
      visual: "Hello there",
      line: "Hello there",
      purpose: "",
    });
    expect(shots[2]?.artworkFrom).toBeUndefined();
    expect(shots[3]).toMatchObject({ purpose: "Beat b (2/2)" });
    expect(shots[3]?.artworkFrom).toBeUndefined();
  });

  test("adjacent split scenes keep artwork on the matching scene but neither inherits figures", () => {
    const source = scene("a", 60);
    const film = video([sliceClip(source, 0, 30, "a"), sliceClip(source, 30, 60, "a-tail")]);
    const shots = filmRowShots(film, production(plan(shot("a", "Beat a"))), null);

    expect(shots.map((entry) => entry.scene)).toEqual(["a", "a-tail"]);
    expect(shots.map((entry) => entry.purpose)).toEqual(["Beat a", "Beat a"]);
    expect(shots[0]?.artworkFrom).toBe("a");
    expect(shots[1]?.artworkFrom).toBeUndefined();
    expect(shots.map((entry) => entry.figures)).toEqual([undefined, undefined]);
  });

  test("names an uncaptioned extra scene in the board language", () => {
    const film = video([scene("x", 30), scene("y", 30)]);
    const content = production(plan(shot("missing", "Beat")));

    expect(
      filmRowShots(film, content, null, canvasEn.sceneName).map((entry) => entry.visual),
    ).toEqual(["Scene 1", "Scene 2"]);
    expect(
      filmRowShots(film, content, null, canvasKo.sceneName).map((entry) => entry.visual),
    ).toEqual(["1번 장면", "2번 장면"]);
  });

  test("trims captions before falling back to the scene name for an extra scene", () => {
    const film = video([
      scene("x", 30, undefined, "   "),
      scene("y", 30, undefined, "  Hello there  "),
    ]);

    const content = production(plan(shot("missing", "Beat")));
    const shots = filmRowShots(film, content, null, canvasEn.sceneName);

    expect(shots[0]).toMatchObject({ visual: "Scene 1", line: "" });
    expect(shots[1]).toMatchObject({ visual: "Hello there", line: "Hello there" });
    expect(filmRowShots(film, content, null, canvasKo.sceneName)[0]?.visual).toBe("1번 장면");
  });

  test("frames a scene at its style check's representative frame, else its middle, never its last", () => {
    const film = video([scene("a", 10), scene("b", 2), scene("c", 4)]);
    const content = production(plan(shot("a", "Beat a"), shot("b", "Beat b"), shot("c", "Beat c")));

    expect(filmRowShots(film, content).map((entry) => entry.frame)).toEqual([4, 10, 13]);
    expect(
      filmRowShots(film, content, checkView({ a: 7, b: 1, c: 9 })).map((entry) => entry.frame),
    ).toEqual([7, 11, 13]);
  });

  test("ignores a style check frame that lands in another changed piece of the shot", () => {
    const film = video([
      scene("a-one", 4, { id: "a", from: 0, until: 4 }),
      scene("b", 4),
      scene("a-two", 4, { id: "a", from: 8, until: 12 }),
    ]);

    const content = production(plan(shot("a", "Beat a"), shot("b", "Beat b")));
    const shots = filmRowShots(film, content, checkView({ a: 9 }));

    expect(shots.map((entry) => entry.frame)).toEqual([1, 5, 9]);
  });
});
