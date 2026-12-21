import { expect, test } from "bun:test";

import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { remove, style } from "./canvasGestures.ts";
import { board, note } from "./canvasHistorySupport.ts";

const box: CanvasItem = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60 };

const arrow = (id: string, y = 30): CanvasItem => ({
  id,
  kind: "arrow",
  x: 0,
  y: 0,
  start: { x: 300, y },
  end: { x: 40, y, bind: { to: "box" } },
  color: "red",
});

const target = (canvas: ReturnType<typeof board>, id: string) => {
  const item = canvas.item(id);

  return item?.kind === "arrow" ? item.end.bind?.to : undefined;
};

test("redoing a rect's creation binds again the arrow its undo froze", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  canvas.agent([{ op: "add", item: arrow("agent") }]);
  await canvas.history.undo();

  expect(canvas.item("box")).toBeUndefined();
  expect(target(canvas, "agent")).toBeUndefined();
  await canvas.history.redo();

  expect(canvas.item("box")).toBeDefined();
  expect(target(canvas, "agent")).toBe("box");
  style(canvas, { size: "l" }, ["agent"]);
  await canvas.transactions.wait();

  expect(canvas.item("agent")).toMatchObject({ size: "l", end: { bind: { to: "box" } } });
  expect(canvas.refusals()).toEqual([]);
});

test("a style set on a redo still on its way lands on the arrow that redo binds again", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  canvas.agent([{ op: "add", item: arrow("agent") }]);
  const release = canvas.hold();
  const steps = [canvas.history.undo(), canvas.history.redo()];

  expect(canvas.shown("agent")).toMatchObject({ end: { bind: { to: "box" } } });
  style(canvas, { size: "l" }, ["agent"]);
  release();
  await Promise.all(steps);
  await canvas.transactions.wait();

  expect(canvas.item("agent")).toMatchObject({ size: "l", end: { bind: { to: "box" } } });
  expect(canvas.refusals()).toEqual([]);
});

test("deleting a rect, undoing and redoing binds and freezes the user's and the agent's arrows", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  await canvas.history.commit([{ op: "add", item: arrow("mine", 20) }]);
  canvas.agent([{ op: "add", item: arrow("agent", 40) }]);
  remove(canvas, ["box"]);
  await canvas.transactions.wait();

  expect([target(canvas, "mine"), target(canvas, "agent")]).toEqual([undefined, undefined]);

  for (let round = 0; round < 2; round += 1) {
    await canvas.history.undo();

    expect(canvas.item("box")).toBeDefined();
    expect([target(canvas, "mine"), target(canvas, "agent")]).toEqual(["box", "box"]);
    await canvas.history.redo();

    expect(canvas.item("box")).toBeUndefined();
    expect([target(canvas, "mine"), target(canvas, "agent")]).toEqual([undefined, undefined]);
  }

  expect([canvas.refusals(), canvas.skipped()]).toEqual([[], 0]);
});

test("an arrow bound after a delete was undone is frozen by the redo and bound by the next undo", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  remove(canvas, ["box"]);
  await canvas.transactions.wait();
  await canvas.history.undo();
  canvas.agent([{ op: "add", item: arrow("agent") }]);
  await canvas.history.redo();

  expect(target(canvas, "agent")).toBeUndefined();
  await canvas.history.undo();

  expect(canvas.item("box")).toBeDefined();
  expect(target(canvas, "agent")).toBe("box");
  expect(canvas.refusals()).toEqual([]);
});

test("an arrow another writer changed between the steps is left as that writer left it", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  await canvas.history.commit([{ op: "add", item: arrow("mine", 20) }]);
  canvas.agent([{ op: "add", item: arrow("agent", 40) }]);
  remove(canvas, ["box"]);
  await canvas.transactions.wait();
  const moved = canvas.item("agent");

  if (moved?.kind !== "arrow") throw new Error("No arrow");
  canvas.agent([{ op: "put", item: { ...moved, start: { x: 500, y: 40 } } }]);
  await canvas.history.undo();

  expect(target(canvas, "mine")).toBe("box");
  expect(canvas.item("agent")).toMatchObject({ start: { x: 500, y: 40 } });
  expect(target(canvas, "agent")).toBeUndefined();
  const mine = canvas.item("mine");

  if (mine?.kind !== "arrow") throw new Error("No arrow");
  canvas.agent([{ op: "put", item: { ...mine, color: "blue" } }]);
  await canvas.history.redo();

  expect(canvas.item("box")).toBeUndefined();
  expect(canvas.item("mine")).toMatchObject({ color: "blue" });
  expect(target(canvas, "mine")).toBeUndefined();
  expect(canvas.refusals()).toEqual([]);
});

test("a redo that can't take a moved rect away leaves the arrows bound to it", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "add", item: box }]);
  canvas.agent([{ op: "add", item: arrow("agent") }]);
  remove(canvas, ["box"]);
  await canvas.transactions.wait();
  await canvas.history.undo();
  canvas.agent([{ op: "move", id: "box", x: 200, y: 0 }]);
  await canvas.history.redo();

  expect(canvas.item("box")).toMatchObject({ x: 200 });
  expect(target(canvas, "agent")).toBe("box");
  expect(canvas.skipped()).toBe(1);
});
