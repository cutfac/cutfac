import { expect, test } from "bun:test";

import { Option } from "effect";

import { defineVideo, type Scene } from "../src/core/composition.ts";
import { bestFrame, checkShot } from "../src/core/styleFrameCheck.ts";
import { film, frame, image, picture, shot, styleSrc } from "./styleFrameFixtures.ts";

const style = () =>
  frame([image("orb", 693, 725, 510, 510, "a"), image("crust", 693, 725, 510, 510, "b")]);

const target = () => shot("shot-5", style());

const at60 = (scenes: Scene[]) =>
  defineVideo({
    version: 1,
    output: "cut.mp4",
    width: 1080,
    height: 1920,
    fps: { num: 60, den: 1 },
    scenes,
  });

const apartAt60 = (until: number) =>
  at60([
    {
      id: "shot-5",
      frames: 60,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { until: 30 }),
        picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 30, until }),
        picture("orb-back", 693, 725, 510, 510, { originId: "orb", from: until }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
      ],
    },
  ]);

test("auto frame evaluates a slowed break at its exact local frame", () => {
  const pair = style();

  const source = film([
    {
      id: "shot-5",
      frames: 90,
      clip: { id: "shot-5", from: 0, until: 30 },
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { until: 1 }),
        picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 1 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", pair));
  const check = checkShot(source, target(), 5, picked, "auto");
  const orb = check.layers.find((layer) => layer.layer === "orb");

  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
  expect(check.time).toBe(orb?.apartAt?.time);
  expect(check.time).toBeCloseTo(1 / 30, 10);
  expect(orb?.actual).toEqual({ x: 693, y: 725, width: 720, height: 720 });
});

test("auto frame evaluates the break in the second replay of a shot", () => {
  const pair = style();
  const background = "#101943";

  const good: Scene = {
    id: "shot-5-a",
    frames: 60,
    clip: { id: "shot-5", from: 0, until: 60 },
    background,
    layers: [
      picture("orb", 693, 725, 510, 510),
      picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
    ],
  };

  const bad: Scene = {
    id: "shot-5-b",
    frames: 60,
    clip: { id: "shot-5", from: 0, until: 60 },
    background,
    layers: [
      picture("orb", 693, 725, 720, 720),
      picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
    ],
  };

  const source = film([good, bad]);
  const picked = Option.getOrThrow(bestFrame(source, "shot-5", pair));

  expect(picked).toBe(29);

  const check = checkShot(source, target(), 5, picked, "auto");
  const orb = check.layers.find((layer) => layer.layer === "orb");

  expect(check.state).toBe("changed");
  expect(check.time).toBe(orb?.apartAt?.time);
  expect(check.time).toBe(2);
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
  expect(orb?.actual).toEqual({ x: 693, y: 725, width: 720, height: 720 });
});

test("persistence spans contiguous split pieces and flags the first frame of the run", () => {
  const pair = style();
  const background = "#101943";

  const first: Scene = {
    id: "shot-5-a",
    frames: 30,
    clip: { id: "shot-5", from: 0, until: 30 },
    background,
    layers: [
      picture("orb", 693, 725, 510, 510, { until: 28 }),
      picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 28 }),
      picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
    ],
  };

  const second: Scene = {
    id: "shot-5-b",
    frames: 30,
    clip: { id: "shot-5", from: 30, until: 60 },
    background,
    layers: [
      picture("orb-big", 693, 725, 720, 720, { originId: "orb" }),
      picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
    ],
  };

  const source = film([first, second]);
  const picked = Option.getOrThrow(bestFrame(source, "shot-5", pair));
  const check = checkShot(source, target(), 5, picked, "auto");
  const orb = check.layers.find((layer) => layer.layer === "orb");

  expect(check.state).toBe("differs");
  expect(check.frame).toBe(28);
  expect(orb?.apartAt).toEqual({ frame: 28, time: 28 / 30 });
  expect(check.time).toBe(orb?.apartAt?.time);
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
});

test("apart persistence needs 0.1 seconds at 60 fps", () => {
  const pair = style();
  const five = apartAt60(35);

  const fiveCheck = checkShot(
    five,
    target(),
    5,
    Option.getOrThrow(bestFrame(five, "shot-5", pair)),
    "auto",
  );

  expect(fiveCheck.state).toBe("matches");

  const six = apartAt60(36);

  const sixCheck = checkShot(
    six,
    target(),
    5,
    Option.getOrThrow(bestFrame(six, "shot-5", pair)),
    "auto",
  );

  const orb = sixCheck.layers.find((layer) => layer.layer === "orb");

  expect(sixCheck.state).toBe("differs");
  expect(sixCheck.frame).toBe(30);
  expect(sixCheck.time).toBe(0.5);
  expect(orb?.apartAt).toEqual({ frame: 30, time: 0.5 });
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
});
