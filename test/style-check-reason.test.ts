import { expect, test } from "bun:test";

import type { ShotCheck } from "../src/core/styleCheckSchema.ts";
import { stripEn } from "../web/src/i18n/strip-en.ts";
import { stripKo } from "../web/src/i18n/strip-ko.ts";
import { styleCheckReason } from "../web/src/lib/style-check-reason.ts";

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

const checkOf = (layers: ShotCheck["layers"]): ShotCheck => ({
  shot: "shot-5",
  number: 5,
  frame: 0,
  by: "auto",
  state: "differs",
  layers,
});

test("a resized layer reads as its style and video sizes in px", () => {
  const resized = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(728, 851, 88, 96),
      issues: ["resized"],
    },
  ]);

  expect(styleCheckReason(resized, ["steam"], stripKo)).toBe("시안 220px → 영상 88px (steam)");
  expect(styleCheckReason(resized, ["steam"], stripEn)).toBe("style 220px → video 88px (steam)");

  const skewed = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(728, 851, 88, 40),
      issues: ["resized"],
    },
  ]);

  expect(styleCheckReason(skewed, ["steam"], stripKo)).toBe(
    "시안 220×240px → 영상 88×40px (steam)",
  );
  expect(styleCheckReason(skewed, ["steam"], stripEn)).toBe(
    "style 220×240px → video 88×40px (steam)",
  );
});

test("a moved layer reads as the rounded distance between centers", () => {
  const moved = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(812, 963, 220, 240),
      issues: ["moved"],
    },
  ]);

  expect(styleCheckReason(moved, ["steam"], stripKo)).toBe("steam 위치 140px 어긋남");
  expect(styleCheckReason(moved, ["steam"], stripEn)).toBe("steam is 140px off");

  const nudged = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(730, 854, 220, 240),
      issues: ["moved"],
    },
  ]);

  expect(styleCheckReason(nudged, ["steam"], stripKo)).toBe("steam 위치 4px 어긋남");
});

test("a multi-instance layer only shows numbers the stored actual supports", () => {
  const moved = checkOf([
    {
      layer: "orb",
      planned: box(693, 725, 510, 510),
      actual: box(793, 725, 510, 510),
      issues: ["moved", "resized"],
    },
  ]);

  expect(styleCheckReason(moved, ["orb"], stripKo)).toBe("orb 위치 100px 어긋남, orb 크기 다름");
  expect(styleCheckReason(moved, ["orb"], stripEn)).toBe("orb is 100px off, orb resized");

  const resized = checkOf([
    {
      layer: "orb",
      planned: box(693, 725, 510, 510),
      actual: box(693, 725, 720, 720),
      issues: ["moved", "resized"],
    },
  ]);

  expect(styleCheckReason(resized, ["orb"], stripKo)).toBe(
    "orb 위치 다름, 시안 510px → 영상 720px (orb)",
  );
  expect(styleCheckReason(resized, ["orb"], stripEn)).toBe(
    "orb moved, style 510px → video 720px (orb)",
  );
});

test("several differences keep the first two reasons and count the rest", () => {
  const layers: ShotCheck["layers"] = [
    { layer: "orb", planned: box(10, 10, 20, 20), issues: ["missing"] },
    { layer: "steam", planned: box(30, 30, 20, 20), issues: ["hidden"] },
    { layer: "crust", planned: box(50, 50, 20, 20), issues: ["replaced"] },
  ];

  expect(styleCheckReason(checkOf(layers), ["orb", "steam", "crust"], stripEn)).toBe(
    "orb missing, steam hidden +1 more",
  );
  expect(styleCheckReason(checkOf(layers), ["orb", "steam", "crust"], stripKo)).toBe(
    "orb 없음, steam 안 보임 외 1곳",
  );
});
