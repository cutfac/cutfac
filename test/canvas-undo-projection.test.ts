import { expect, test } from "bun:test";

import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { historyStore } from "../web/src/components/editor/canvas-history.ts";
import { grip, style } from "./canvasGestures.ts";
import { board, note } from "./canvasHistorySupport.ts";

const box: CanvasItem = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60, rev: 5 };

test("a grip move made right after undoing a move still on its way lands where it was dropped", async () => {
  const canvas = board([note("a")]);
  const release = canvas.hold();
  const first = canvas.history.commit(grip(canvas, "a", 10));
  const undone = canvas.history.undo();

  expect(canvas.shown("a")).toMatchObject({ x: 0 });
  const second = canvas.history.commit(grip(canvas, "a", 20));

  release();

  expect([await first, await second]).toEqual([true, true]);
  await undone;
  expect(canvas.item("a")).toMatchObject({ x: 20 });
  expect(canvas.refusals()).toEqual([]);
});

test("a style set right after undoing a style still on its way keeps only the new style", async () => {
  const canvas = board([box]);
  const release = canvas.hold();

  style(canvas, { color: "red" });
  const undone = canvas.history.undo();
  style(canvas, { fill: "solid" });
  release();
  await undone;
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ fill: "solid" });
  expect(canvas.item("box")).not.toHaveProperty("color");
  expect(canvas.refusals()).toEqual([]);
});

test("a style built on an undo that another writer kept from landing is refused, not rebased", async () => {
  const canvas = board([box, note("other")]);

  style(canvas, { color: "red" });
  await canvas.transactions.wait();
  const release = canvas.hold();
  const held = canvas.history.commit([{ op: "move", id: "other", x: 1, y: 0 }], { record: false });
  const undone = canvas.history.undo();
  style(canvas, { fill: "solid" });
  canvas.agent([{ op: "move", id: "box", x: 90, y: 0 }], false);
  release();
  await Promise.all([held, undone]);
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ x: 90, color: "red" });
  expect(canvas.item("box")).not.toHaveProperty("fill");
  expect(canvas.skipped()).toBe(1);
  expect(canvas.refusals()).toEqual(["That item changed on the board."]);
});

test("a late save through a closed item's controller saves there and records in no other history", async () => {
  const store = historyStore();
  store.open("first");
  const first = board([note("n")], { store });
  store.open("second");
  const second = board([note("m")], { store });

  expect(await first.history.commit([{ op: "write", id: "n", text: "late" }])).toBeTrue();
  expect(first.item("n")).toMatchObject({ text: "late" });
  expect(store.get().undo).toEqual([]);

  await second.history.commit([{ op: "move", id: "m", x: 40, y: 0 }]);

  expect(await first.history.undo()).toBeFalse();
  expect(second.item("m")).toMatchObject({ x: 40 });
  expect(store.get().undo).toHaveLength(1);
});
