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

  expect(styleCheckReason(resized, ["steam"], stripKo)).toBe(
    "레이어 하나 크기가 달라요 (시안 220px → 영상 88px)",
  );
  expect(styleCheckReason(resized, ["steam"], stripEn)).toBe(
    "1 layer resized (style 220px → video 88px)",
  );

  const skewed = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(728, 851, 88, 40),
      issues: ["resized"],
    },
  ]);

  expect(styleCheckReason(skewed, ["steam"], stripKo)).toBe(
    "레이어 하나 크기가 달라요 (시안 220×240px → 영상 88×40px)",
  );
  expect(styleCheckReason(skewed, ["steam"], stripEn)).toBe(
    "1 layer resized (style 220×240px → video 88×40px)",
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

  expect(styleCheckReason(moved, ["steam"], stripKo)).toBe("레이어 하나 위치가 140px 어긋나요");
  expect(styleCheckReason(moved, ["steam"], stripEn)).toBe("1 layer is 140px off");

  const nudged = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(730, 854, 220, 240),
      issues: ["moved"],
    },
  ]);

  expect(styleCheckReason(nudged, ["steam"], stripKo)).toBe("레이어 하나 위치가 4px 어긋나요");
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

  expect(styleCheckReason(moved, ["orb"], stripKo)).toBe(
    "레이어 하나 위치가 100px 어긋나요, 레이어 하나 크기가 달라요",
  );
  expect(styleCheckReason(moved, ["orb"], stripEn)).toBe("1 layer is 100px off, 1 layer resized");

  const resized = checkOf([
    {
      layer: "orb",
      planned: box(693, 725, 510, 510),
      actual: box(693, 725, 720, 720),
      issues: ["moved", "resized"],
    },
  ]);

  expect(styleCheckReason(resized, ["orb"], stripKo)).toBe(
    "레이어 하나 위치가 달라요, 레이어 하나 크기가 달라요 (시안 510px → 영상 720px)",
  );
  expect(styleCheckReason(resized, ["orb"], stripEn)).toBe(
    "1 layer moved, 1 layer resized (style 510px → video 720px)",
  );
});

test("several differences keep the first two reasons and count the rest", () => {
  const layers: ShotCheck["layers"] = [
    { layer: "orb", planned: box(10, 10, 20, 20), issues: ["missing"] },
    { layer: "steam", planned: box(30, 30, 20, 20), issues: ["hidden"] },
    { layer: "crust", planned: box(50, 50, 20, 20), issues: ["replaced"] },
  ];

  expect(styleCheckReason(checkOf(layers), ["orb", "steam", "crust"], stripEn)).toBe(
    "1 layer missing, 1 layer hidden +1 more",
  );
  expect(styleCheckReason(checkOf(layers), ["orb", "steam", "crust"], stripKo)).toBe(
    "레이어 하나가 없어요, 레이어 하나가 안 보여요 외 1곳",
  );
});

test("layers with the same difference share one counted reason and keep px details", () => {
  const missing = checkOf([
    { layer: "orb", planned: box(0, 0, 20, 20), issues: ["missing"] },
    { layer: "steam", planned: box(30, 30, 20, 20), issues: ["missing"] },
  ]);

  expect(styleCheckReason(missing, ["orb", "steam"], stripKo)).toBe("레이어 2개가 없어요");
  expect(styleCheckReason(missing, ["orb", "steam"], stripEn)).toBe("2 layers missing");

  const moved = checkOf([
    { layer: "orb", planned: box(0, 0, 20, 20), actual: box(10, 0, 20, 20), issues: ["moved"] },
    { layer: "steam", planned: box(0, 0, 20, 20), actual: box(10, 0, 20, 20), issues: ["moved"] },
  ]);

  expect(styleCheckReason(moved, ["orb", "steam"], stripKo)).toBe(
    "레이어 2개 위치가 10px 어긋나요",
  );
  expect(styleCheckReason(moved, ["orb", "steam"], stripEn)).toBe("2 layers are 10px off");

  const far = checkOf([
    { layer: "orb", planned: box(0, 0, 20, 20), actual: box(10, 0, 20, 20), issues: ["moved"] },
    { layer: "steam", planned: box(0, 0, 20, 20), actual: box(30, 0, 20, 20), issues: ["moved"] },
  ]);

  expect(styleCheckReason(far, ["orb", "steam"], stripKo)).toBe(
    "레이어 하나 위치가 10px 어긋나요, 레이어 하나 위치가 30px 어긋나요",
  );
  expect(styleCheckReason(far, ["orb", "steam"], stripEn)).toBe(
    "1 layer is 10px off, 1 layer is 30px off",
  );

  const resized = checkOf([
    {
      layer: "orb",
      planned: box(0, 0, 220, 220),
      actual: box(0, 0, 88, 88),
      issues: ["resized"],
    },
    {
      layer: "steam",
      planned: box(0, 0, 220, 220),
      actual: box(0, 0, 88, 88),
      issues: ["resized"],
    },
  ]);

  expect(styleCheckReason(resized, ["orb", "steam"], stripKo)).toBe(
    "레이어 2개 크기가 달라요 (시안 220px → 영상 88px)",
  );
  expect(styleCheckReason(resized, ["orb", "steam"], stripEn)).toBe(
    "2 layers resized (style 220px → video 88px)",
  );
});

test("a layer pair that comes apart counts both layers", () => {
  const layers: ShotCheck["layers"] = [
    {
      layer: "orb",
      planned: box(0, 0, 100, 100),
      issues: ["apart"],
      apartFrom: ["crust"],
    },
    {
      layer: "crust",
      planned: box(0, 0, 100, 100),
      issues: ["apart"],
      apartFrom: ["orb"],
    },
  ];

  expect(styleCheckReason(checkOf(layers), ["orb", "crust"], stripKo)).toBe(
    "레이어 2개가 어긋나요",
  );
  expect(styleCheckReason(checkOf(layers), ["orb", "crust"], stripEn)).toBe(
    "2 layers are no longer aligned",
  );
});

test("reason text never names style-frame layer ids", () => {
  const check = checkOf([
    {
      layer: "steam",
      planned: box(728, 851, 220, 240),
      actual: box(728, 851, 88, 96),
      issues: ["resized"],
    },
    {
      layer: "orb",
      planned: box(693, 725, 510, 510),
      actual: box(793, 725, 510, 510),
      issues: ["moved", "resized"],
    },
    { layer: "crust", planned: box(0, 0, 10, 10), issues: ["missing"] },
  ]);

  for (const t of [stripEn, stripKo]) {
    const text = styleCheckReason(check, ["steam", "orb", "crust"], t);

    for (const id of ["steam", "orb", "crust"]) expect(text).not.toContain(id);
  }
});
