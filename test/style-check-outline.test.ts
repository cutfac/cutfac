import { expect, test } from "bun:test";

import type { ShotCheck } from "../src/core/styleCheckSchema.ts";
import { checkShot } from "../src/core/styleFrameCheck.ts";
import { isOnCheckedFrame, layerOutlines } from "../web/src/lib/style-check-outline.ts";
import { film, frame, image, shot } from "./styleFrameFixtures.ts";

const checkOf = (layers: ShotCheck["layers"]): ShotCheck => ({
  shot: "shot-5",
  number: 5,
  frame: 0,
  by: "auto",
  state: "differs",
  layers,
});

test("flagged layer boxes scale from film-center coordinates to the picture", () => {
  const check = checkOf([
    {
      layer: "steam",
      planned: { x: 100, y: 200, width: 60, height: 40 },
      actual: { x: 150, y: 200, width: 60, height: 40 },
      issues: ["moved"],
    },
    {
      layer: "crust",
      planned: { x: 50, y: 50, width: 20, height: 20 },
      issues: ["missing"],
    },
    {
      layer: "orb",
      planned: { x: 80, y: 80, width: 20, height: 20 },
      actual: { x: 80, y: 80, width: 20, height: 20 },
      issues: [],
    },
  ]);

  expect(layerOutlines(check, { width: 200, height: 400 })).toEqual({
    style: [
      { left: 0.35, top: 0.45, width: 0.3, height: 0.1 },
      { left: 0.2, top: 0.1, width: 0.1, height: 0.05 },
    ],
    video: [{ left: 0.6, top: 0.45, width: 0.3, height: 0.1 }],
  });
});

test("no boxes are outlined without a check or frame size", () => {
  const check = checkOf([
    {
      layer: "steam",
      planned: { x: 0, y: 0, width: 2, height: 2 },
      issues: ["missing"],
    },
  ]);

  expect(layerOutlines(undefined, { width: 200, height: 400 })).toEqual({ style: [], video: [] });
  expect(layerOutlines(check, { width: 0, height: 400 })).toEqual({ style: [], video: [] });
});

test("the player is on the checked frame only within half a frame of its time", () => {
  const fps = { num: 30, den: 1 };

  expect(isOnCheckedFrame(2, 2, fps)).toBeTrue();
  expect(isOnCheckedFrame(2.01, 2, fps)).toBeTrue();
  expect(isOnCheckedFrame(2.02, 2, fps)).toBeFalse();
  expect(isOnCheckedFrame(2, undefined, fps)).toBeFalse();
});

test("a square style frame on a 9:16 film keeps the layer's own relative box", () => {
  const style = frame([image("steam", 200, 300, 200, 100)], 1000, 1000);

  const check = checkShot(
    film([{ id: "shot-5", frames: 30, background: "#101943", layers: [] }], 1080, 1920),
    shot("shot-5", style),
    5,
    0,
    "auto",
  );

  expect(layerOutlines(check, { width: 1080, height: 1920 }).style).toEqual([
    { left: 0.1, top: 0.25, width: 0.2, height: 0.1 },
  ]);
});
