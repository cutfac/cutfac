import { expect, test } from "bun:test";

import { Option, Result } from "effect";

import { applyClipCommand } from "../src/core/clipCommands.ts";
import { anchorSelection } from "../src/core/clipSelection.ts";
import { defineVideo } from "../src/core/composition.ts";
import { playWindows } from "../web/src/lib/side-by-side.ts";

test("each take of a part plays to its own end, shifted by how much longer or shorter it is", () => {
  expect(playWindows({ start: 12, end: 15 }, [15, 13.5, 16.5], 0)).toEqual([
    { start: 12, end: 15 },
    { start: 12, end: 13.5 },
    { start: 12, end: 16.5 },
  ]);
});

test("a take that cut the part away still starts with the others and stops at its end", () => {
  expect(playWindows({ start: 12, end: 15 }, [15, 12], 0)).toEqual([
    { start: 12, end: 15 },
    { start: 12, end: 12 },
  ]);
});

test("without a part, each plays from where the edit shows to its own end", () => {
  expect(playWindows({ start: 3 }, [15, 9], 0)).toEqual([
    { start: 3, end: 15 },
    { start: 3, end: 9 },
  ]);
  expect(playWindows({}, [15, 18], undefined)).toEqual([
    { start: 0, end: 15 },
    { start: 0, end: 18 },
  ]);
});

test("comparison loops the same shot after an earlier speed change and a shorter take", () => {
  const doc = defineVideo({
    version: 1,
    output: "test.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "card", frames: 90, background: "#111111", layers: [] }],
  });

  const target = { start: 0.8, end: 1.8 };
  const anchor = Option.getOrThrow(anchorSelection(doc, target));

  const moved = Result.getOrThrow(
    applyClipCommand(doc, { kind: "speed", rate: 2, range: { from: 0, until: 12 } }),
  );

  const shortened = Result.getOrThrow(
    applyClipCommand(moved, { kind: "speed", rate: 2, range: { from: 18, until: 48 } }),
  );

  expect(playWindows(target, [3, 2.8, 2.3], 0, { anchor, films: [doc, moved, shortened] })).toEqual(
    [
      { start: 0.8, end: 1.8 },
      { start: 0.6, end: 1.6 },
      { start: 0.6, end: 1.1 },
    ],
  );
});
