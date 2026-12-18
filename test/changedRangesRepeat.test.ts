import { expect, test } from "bun:test";

import {
  changedRanges,
  defineVideo,
  type Composition,
  type Visual,
} from "../src/core/composition.ts";

type Scene = Composition["scenes"][number];

const clip = { id: "x", from: 0, until: 30 };

const scene = (id: string, layers: readonly Visual[] = []): Scene => ({
  id,
  frames: 30,
  background: "#111111",
  layers,
  clip,
});

const film = (scenes: readonly Scene[]) =>
  defineVideo({
    version: 1,
    output: "a.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes,
  });

test("showing the same shot twice finishes and marks the added scene", () => {
  const before = film([scene("s1")]);
  const after = film([scene("s1"), scene("s2")]);

  expect(changedRanges(before, after)).toEqual([{ from: 30, until: 60 }]);
});

test("changing a layer on one of two repeated shots marks only that scene", () => {
  const before = film([scene("s1"), scene("s2")]);

  const box: Visual = {
    kind: "box",
    id: "box",
    x: 80,
    y: 45,
    width: 20,
    height: 20,
    color: "#ffffff",
  };

  expect(changedRanges(before, film([scene("s1"), scene("s2", [box])]))).toEqual([
    { from: 30, until: 60 },
  ]);
  expect(changedRanges(before, film([scene("s1", [box]), scene("s2")]))).toEqual([
    { from: 0, until: 30 },
  ]);
});
