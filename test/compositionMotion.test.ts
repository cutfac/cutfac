import { expect, test } from "bun:test";

import type { Scene, Visual } from "../src/core/composition.ts";
import { layerBounds, placement } from "../src/core/composition.ts";
import { layerMotion, motionCommands, sendcmdFilter } from "../src/core/compositionMotion.ts";

type BoxLayer = Extract<Visual, { kind: "box" }>;

const box = (extra: Partial<BoxLayer> = {}): Visual => ({
  kind: "box",
  id: "dot",
  color: "#ffffff",
  x: 20,
  y: 45,
  width: 10,
  height: 10,
  ...extra,
});

const scene = (frames: number, layers: readonly Visual[] = []): Scene => ({
  id: "scene",
  frames,
  background: "#000000",
  layers,
});

test("motion samples the preview bounds and clamps to the motion window", () => {
  const layer = box({
    toX: 140,
    toY: 45,
    easing: "easeInOut",
    from: 0,
    until: 30,
    motion: { from: 5, until: 20 },
  });

  const film = scene(30, [layer]);
  const motion = layerMotion(layer, film, 0, 30, 160);
  const span = placement(layer, film.frames);
  const bounds = (frame: number) => layerBounds(layer, span, frame, 160);

  expect(motion.x).toBe(bounds(0).x);
  expect(motion.y).toBe(bounds(0).y);
  expect(bounds(2)).toMatchObject({ x: 15, y: 40 });
  expect(bounds(12)).toMatchObject({ x: 75, y: 40 });
  expect(bounds(25)).toMatchObject({ x: 135, y: 40 });
  expect(motion.steps.find((step) => step.frame === 12)).toEqual({
    frame: 12,
    x: 75,
    y: 40,
  });
  expect(motion.steps.at(-1)).toEqual({ frame: 19, x: 135, y: 40 });

  let at = { x: motion.x, y: motion.y };
  let next = 0;

  for (let frame = 0; frame < 30; frame++) {
    const step = motion.steps[next];

    if (step?.frame === frame) {
      at = { x: step.x, y: step.y };
      next++;
    }

    expect(at).toEqual({ x: bounds(frame).x, y: bounds(frame).y });
  }
});

test("a static layer has no motion commands and uses the preview bounds", () => {
  const layer = box({ width: 11, height: 11 });
  const film = scene(30, [layer]);
  const motion = layerMotion(layer, film, 0, 30, 160);
  const span = placement(layer, film.frames);

  expect(motion).toEqual({
    x: layerBounds(layer, span, 0, 160).x,
    y: layerBounds(layer, span, 0, 160).y,
    steps: [],
  });
  expect(motion).toEqual({ x: 15, y: 40, steps: [] });
});

test("motion commands target the named overlay at frame midpoints", () => {
  const steps = [{ frame: 6, x: 17, y: 40 }];

  expect(motionCommands(0, 0, steps, { num: 30, den: 1 })).toEqual([
    "0.183333 overlay@l0 x 17",
    "0.183333 overlay@l0 y 40",
  ]);
  expect(motionCommands(2, 10, [{ frame: 12, x: -5, y: 7 }], { num: 30000, den: 1001 })).toEqual([
    "0.050050 overlay@l2 x -5",
    "0.050050 overlay@l2 y 7",
  ]);
  expect(sendcmdFilter("/tmp/motion.cmd")).toBe("sendcmd=f=/tmp/motion.cmd");
  expect(sendcmdFilter("/tmp/a:b,c.cmd")).toBe("sendcmd=f=/tmp/a\\\\:b\\,c.cmd");
});
