import { expect, test } from "bun:test";

import { Option } from "effect";

import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import {
  clipboardText,
  copyCanvas,
  pasteCanvas,
  readFigures,
} from "../web/src/components/editor/figures/figure-clipboard.ts";
import { board, note } from "./canvasHistorySupport.ts";

const box: CanvasItem = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60, rev: 5 };

const view = { x: 0, y: 0, w: 500, h: 500 };

test("an item copied while its write is on the way reads back and pastes", async () => {
  const canvas = board([box, note("n")]);
  const release = canvas.hold();
  const moved = canvas.history.commit([{ op: "move", id: "box", x: 40, y: 0 }]);
  const { items } = canvas.view();
  const picked = items.filter((item) => item.id !== "n");

  expect(picked[0]?.rev).toBeLessThan(0);
  const text = clipboardText(copyCanvas(picked, canvasLookup(items)));

  const pasted = Option.map(Option.flatMap(text, readFigures), (read) =>
    pasteCanvas(read, view, false),
  );

  expect(Option.getOrThrow(pasted)).toEqual([
    expect.objectContaining({ kind: "rect", x: 40, w: 80 }),
  ]);
  expect(Option.getOrThrow(pasted)[0]).not.toHaveProperty("rev");
  release();
  await moved;
});

test("clipboard text that would not read back is never offered, so a cut removes nothing", () => {
  const unreadable = {
    cutfac: "figures/1",
    space: "canvas",
    items: [{ ...box, rev: -2 }],
  } as const;

  expect(Option.isNone(clipboardText(unreadable))).toBeTrue();
});
