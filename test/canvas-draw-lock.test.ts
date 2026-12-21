import { expect, test } from "bun:test";

import { drawLock } from "../web/src/components/editor/figures/draw-lock.ts";

const idle = { previewing: false, comparing: false, layoutLocked: false, pan: false };

test("a draw tool held off by the board's mode names that mode", () => {
  expect(drawLock({ ...idle, previewing: true, layoutLocked: true })).toBe("previewing");
  expect(drawLock({ ...idle, comparing: true, layoutLocked: true })).toBe("comparing");
  expect(drawLock({ ...idle, layoutLocked: true })).toBe("editing");
});

test("no reason shows while the draw tools are on, panning included", () => {
  expect(drawLock(idle)).toBeUndefined();
  expect(drawLock({ ...idle, comparing: true, layoutLocked: true, pan: true })).toBeUndefined();
});
