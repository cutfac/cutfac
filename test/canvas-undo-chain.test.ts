import { expect, test } from "bun:test";

import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { grip, style } from "./canvasGestures.ts";
import { board, note } from "./canvasHistorySupport.ts";

const box: CanvasItem = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60, rev: 5 };

const arrow: CanvasItem = {
  id: "arrow",
  kind: "arrow",
  x: 0,
  y: 0,
  start: { x: 300, y: 30 },
  end: { x: 40, y: 30, bind: { to: "box" } },
  color: "red",
};

test("a style built on an undo's projection is refused once another writer changed what it showed", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  canvas.agent([{ op: "add", item: arrow }]);
  const release = canvas.hold();
  const held = canvas.history.commit([{ op: "move", id: "n", x: 5, y: 0 }], { record: false });
  const undone = canvas.history.undo();

  expect(canvas.shown("box")).toBeUndefined();
  expect(canvas.shown("arrow")).toMatchObject({ color: "red" });
  expect(canvas.shown("arrow")).not.toHaveProperty("end.bind");
  style(canvas, { size: "l" }, ["arrow"]);
  const now = canvas.item("arrow");

  if (now?.kind !== "arrow") throw new Error("No arrow");
  canvas.agent([{ op: "put", item: { ...now, color: "blue", text: "agent edit" } }]);
  release();
  await Promise.all([held, undone]);
  await canvas.transactions.wait();

  expect(canvas.item("box")).toBeUndefined();
  expect(canvas.item("arrow")).toMatchObject({ color: "blue", text: "agent edit" });
  expect(canvas.item("arrow")).not.toHaveProperty("size");
  expect(canvas.refusals()).toEqual(["That item changed on the board."]);
});

test("a grip move after two quick undos lands where it was dropped", async () => {
  const canvas = board([note("a")]);

  await canvas.history.commit(grip(canvas, "a", 10));
  await canvas.history.commit(grip(canvas, "a", 20));
  const release = canvas.hold();
  const undone = [canvas.history.undo(), canvas.history.undo()];

  expect(canvas.shown("a")).toMatchObject({ x: 0 });
  const moved = canvas.history.commit(grip(canvas, "a", 30));

  release();

  expect(await moved).toBeTrue();
  await Promise.all(undone);
  expect(canvas.item("a")).toMatchObject({ x: 30 });
  expect(canvas.refusals()).toEqual([]);
});

test("a grip move after undoing two moves still on their way lands where it was dropped", async () => {
  const canvas = board([note("a")]);
  const release = canvas.hold();
  const moves = [canvas.history.commit(grip(canvas, "a", 10))];

  moves.push(canvas.history.commit(grip(canvas, "a", 20)));
  const undone = [canvas.history.undo(), canvas.history.undo()];

  expect(canvas.shown("a")).toMatchObject({ x: 0 });
  moves.push(canvas.history.commit(grip(canvas, "a", 30)));
  release();

  expect(await Promise.all(moves)).toEqual([true, true, true]);
  await Promise.all(undone);
  expect(canvas.item("a")).toMatchObject({ x: 30 });
  expect(canvas.refusals()).toEqual([]);
});

test("a grip move after a move, its undo and its redo, all on their way, lands where it was dropped", async () => {
  const canvas = board([note("a")]);
  const release = canvas.hold();
  const moved = canvas.history.commit(grip(canvas, "a", 10));
  const steps = [canvas.history.undo(), canvas.history.redo()];

  expect(canvas.shown("a")).toMatchObject({ x: 10 });
  const dropped = canvas.history.commit(grip(canvas, "a", 80));

  release();

  expect([await moved, await dropped]).toEqual([true, true]);
  await Promise.all(steps);
  expect(canvas.item("a")).toMatchObject({ x: 80 });
  expect(canvas.refusals()).toEqual([]);
});

test("a fill set after two quick undos of styles keeps neither style", async () => {
  const canvas = board([box]);

  style(canvas, { color: "red" });
  await canvas.transactions.wait();
  style(canvas, { size: "l" });
  await canvas.transactions.wait();
  const release = canvas.hold();
  const undone = [canvas.history.undo(), canvas.history.undo()];

  style(canvas, { fill: "solid" });
  release();
  await Promise.all(undone);
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ fill: "solid" });
  expect(canvas.item("box")).not.toHaveProperty("color");
  expect(canvas.item("box")).not.toHaveProperty("size");
  expect(canvas.refusals()).toEqual([]);
});

test("a fill set after two quick redos of styles keeps both styles", async () => {
  const canvas = board([box]);

  style(canvas, { color: "red" });
  await canvas.transactions.wait();
  style(canvas, { size: "l" });
  await canvas.transactions.wait();
  await canvas.history.undo();
  await canvas.history.undo();
  const release = canvas.hold();
  const redone = [canvas.history.redo(), canvas.history.redo()];

  style(canvas, { fill: "solid" });
  release();
  await Promise.all(redone);
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ color: "red", size: "l", fill: "solid" });
  expect(canvas.refusals()).toEqual([]);
});

test("a live reload that already shows a style doesn't bring it back in the undo's preview", async () => {
  const canvas = board([box]);
  const reply = canvas.holdReply();

  style(canvas, { color: "red" });
  canvas.refresh();
  const undone = canvas.history.undo();

  expect(canvas.shown("box")).not.toHaveProperty("color");
  style(canvas, { fill: "solid" });
  reply();
  await undone;
  await canvas.transactions.wait();

  expect(canvas.item("box")).toMatchObject({ fill: "solid" });
  expect(canvas.item("box")).not.toHaveProperty("color");
  expect(canvas.refusals()).toEqual([]);
});

test("a drag back to where a note was, undone at once, doesn't refuse the next drag", async () => {
  const canvas = board([note("n")]);
  const release = canvas.hold();
  const still = canvas.history.commit(grip(canvas, "n", 0));
  const undone = canvas.history.undo();
  const moved = canvas.history.commit(grip(canvas, "n", 20));

  release();

  expect([await still, await moved]).toEqual([true, true]);
  await undone;
  expect(canvas.item("n")).toMatchObject({ x: 20 });
  expect(canvas.refusals()).toEqual([]);
});
