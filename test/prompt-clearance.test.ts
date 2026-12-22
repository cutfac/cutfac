import { expect, test } from "bun:test";

import {
  clampPromptPlacement,
  figurePromptPlacement,
} from "../web/src/components/editor/figure-prompt-place.ts";

const pane = {
  bottomInset: 72,
  barHeight: 32,
  gap: 8,
  selectionTop: 40,
  selectionBottom: 80,
  occluders: [],
};

test("a short pane scrolls an expanded prompt above the bottom toolbar and below its bar", () => {
  const space = { ...pane, paneHeight: 180, promptHeight: 140 };
  const usable = space.paneHeight - space.bottomInset;

  const { barTop, promptTop, maxPromptHeight, compact } = clampPromptPlacement(
    figurePromptPlacement(space),
    space,
  );

  expect(compact).toBe(false);
  expect(maxPromptHeight).toBe(68);
  expect(barTop + space.barHeight).toBeLessThanOrEqual(promptTop - space.gap);
  expect(promptTop + Math.min(space.promptHeight, maxPromptHeight)).toBeLessThanOrEqual(usable);
});

test("a pane too short for separate bar and prompt layers compacts to its usable height", () => {
  const space = { ...pane, paneHeight: 104, promptHeight: 140 };

  const { barTop, promptTop, maxPromptHeight, compact } = clampPromptPlacement(
    figurePromptPlacement(space),
    space,
  );

  expect(compact).toBe(true);
  expect(maxPromptHeight).toBe(32);
  expect([barTop, promptTop]).toEqual([0, 0]);
});

test("a narrow usable band below the minimum input row compacts rather than leaving one pixel", () => {
  const space = { ...pane, paneHeight: 113, promptHeight: 140 };

  const { barTop, promptTop, maxPromptHeight, compact } = clampPromptPlacement(
    figurePromptPlacement(space),
    space,
  );

  expect(compact).toBe(true);
  expect(maxPromptHeight).toBe(41);
  expect([barTop, promptTop]).toEqual([0, 0]);
});

test("an empty usable height still reports a compact placement with no room", () => {
  const space = { ...pane, paneHeight: 72, promptHeight: 140 };

  const { barTop, promptTop, maxPromptHeight, compact } = clampPromptPlacement(
    figurePromptPlacement(space),
    space,
  );

  expect(compact).toBe(true);
  expect(maxPromptHeight).toBe(0);
  expect([barTop, promptTop]).toEqual([0, 0]);
});
