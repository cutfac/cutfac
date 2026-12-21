import { expect, test } from "bun:test";

import type { CanvasItem, CanvasOp } from "../src/core/planningCanvas.ts";
import { roomMoves } from "../web/src/components/editor/canvas-data.ts";
import { itemTransactions } from "../web/src/components/editor/canvas-transactions.ts";
import { board, note } from "./canvasHistorySupport.ts";

const box = { id: "box", kind: "rect", x: 0, y: 0, w: 80, h: 60 } as const;

const conflict = "That item changed on the board.";

test("a gesture goes out as one request however many ops it holds", async () => {
  const canvas = board([]);

  const notes = Array.from({ length: 100 }, (_, i): CanvasOp => ({
    op: "add",
    item: note(`n${i}`),
  }));

  expect(await canvas.history.commit(notes)).toBeTrue();
  expect(canvas.requests.map((ops) => ops.length)).toEqual([100]);
});

test("two quick edits of a figure, each built from the rev it shows, both land", async () => {
  const canvas = board([{ ...box, rev: 5 }]);
  const release = canvas.hold();
  const read = () => canvas.shown("box")?.rev ?? 0;

  const color = canvas.history.commit([
    { op: "put", item: { ...box, color: "red" }, expected: { rev: read() } },
  ]);

  const fill = canvas.history.commit([
    { op: "put", item: { ...box, color: "red", fill: "solid" }, expected: { rev: read() } },
  ]);

  release();

  expect([await color, await fill]).toEqual([true, true]);
  expect(canvas.item("box")).toMatchObject({ color: "red", fill: "solid" });
});

test("a put built from a rev another writer has since changed is refused, not applied", async () => {
  const canvas = board([{ ...box, rev: 5 }]);
  const read = canvas.shown("box")?.rev ?? 0;

  canvas.agent([{ op: "put", item: { ...box, color: "blue" } }]);

  expect(
    await canvas.history.commit([
      { op: "put", item: { ...box, fill: "solid" }, expected: { rev: read } },
    ]),
  ).toBeFalse();
  expect(canvas.item("box")).toEqual({ ...box, color: "blue", rev: 6 } satisfies CanvasItem);
  expect(canvas.refusals()).toEqual([conflict]);
});

test("a gesture built on a pending undo conflicts when the undo could not land", async () => {
  const canvas = board([note("a"), note("b")]);

  await canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);
  const release = canvas.hold();
  const before = canvas.history.commit([{ op: "move", id: "b", x: 30, y: 0 }], { record: false });
  const undone = canvas.history.undo();
  const read = canvas.shown("a")?.rev ?? 0;
  canvas.agent([{ op: "write", id: "a", text: "agent" }]);

  expect(read).toBeLessThan(0);

  const dragged = canvas.history.commit([
    { op: "move", id: "a", x: 80, y: 0, expected: { rev: read } },
  ]);

  release();
  await Promise.all([before, undone]);

  expect(await dragged).toBeFalse();
  expect(canvas.item("a")).toMatchObject({ x: 50, text: "agent" });
  expect(canvas.skipped()).toBe(1);
});

test("a transaction naming an item another writer removed is refused whole", async () => {
  const canvas = board([note("a"), note("b")]);

  canvas.agent([{ op: "remove", id: "b" }]);

  expect(
    await canvas.history.commit([
      { op: "move", id: "a", x: 10, y: 0 },
      { op: "move", id: "b", x: 10, y: 0 },
    ]),
  ).toBeFalse();
  expect(canvas.item("a")).toMatchObject({ x: 0 });
  expect(canvas.requests).toEqual([]);
  expect(canvas.refusals()).toEqual([conflict]);
});

test("a refused write leaves pending writes to other items built on what they show", async () => {
  const canvas = board([{ ...box, rev: 5 }, note("a")]);
  const read = () => canvas.shown("box")?.rev ?? 0;

  canvas.agent([{ op: "write", id: "a", text: "agent" }], false);
  const release = canvas.hold();

  const color = canvas.history.commit([
    { op: "put", item: { ...box, color: "red" }, expected: { rev: read() } },
  ]);

  const refused = canvas.history.commit([
    { op: "move", id: "a", x: 50, y: 0, expected: { rev: canvas.shown("a")?.rev ?? 0 } },
  ]);

  const fill = canvas.history.commit([
    { op: "put", item: { ...box, color: "red", fill: "solid" }, expected: { rev: read() } },
  ]);

  release();

  expect([await color, await refused, await fill]).toEqual([true, false, true]);
  expect(canvas.item("box")).toMatchObject({ color: "red", fill: "solid" });
});

test("a gesture built before this window's newer write is not rebased over it", async () => {
  const canvas = board([{ ...box, rev: 5 }]);
  const read = () => canvas.shown("box")?.rev ?? 0;
  const release = canvas.hold();

  const color = canvas.history.commit([
    { op: "put", item: { ...box, color: "red" }, expected: { rev: read() } },
  ]);

  const stale = read();

  const fill = canvas.history.commit([
    { op: "put", item: { ...box, color: "red", fill: "solid" }, expected: { rev: read() } },
  ]);

  const late = canvas.history.commit([
    { op: "put", item: { ...box, color: "blue" }, expected: { rev: stale } },
  ]);

  release();

  expect([await color, await fill, await late]).toEqual([true, true, false]);
  expect(canvas.item("box")).toMatchObject({ color: "red", fill: "solid" });
});

test("making room for a duplicated row is refused whole once another writer moved an item below", async () => {
  const lower: CanvasItem = { id: "lower", kind: "row", x: 0, y: 500, version: "v1", rev: 2 };
  const canvas = board([note("beside", 0), lower]);
  const read = { items: [canvas.item("beside")!, canvas.item("lower")!] };

  const push = roomMoves(read, [
    { id: "beside", x: 0, y: 400 },
    { id: "lower", x: 0, y: 900 },
  ]);

  canvas.agent([{ op: "move", id: "lower", x: 40, y: 700 }]);

  expect(await canvas.history.commit(push)).toBeFalse();
  expect(canvas.item("beside")).toMatchObject({ x: 0, y: 0 });
  expect(canvas.item("lower")).toMatchObject({ x: 40, y: 700 });
  expect(canvas.shown("lower")).toMatchObject({ x: 40, y: 700 });
  expect(canvas.refusals()).toEqual([conflict]);
});

test("settling waits for a write made from an earlier page of the same item", async () => {
  const forItem = itemTransactions();
  const refusals: string[] = [];

  const deps = {
    send: () => Promise.reject(new Error(conflict)),
    acknowledged: () => ({ items: [note("a")] }),
    saved: () => {},
    refused: async (error: Error) => {
      refusals.push(error.message);
    },
    reloadFailed: () => () => {},
  };

  const write = forItem("item", deps).commit({ ops: [{ op: "move", id: "a", x: 5, y: 0 }] });

  expect(await forItem("item", deps).settled()).toBeFalse();
  expect(await write).toBeFalse();
  expect(refusals).toEqual([conflict]);
});

test("settling reports a refused write queued before it was asked", async () => {
  const canvas = board([note("a")]);

  canvas.agent([{ op: "write", id: "a", text: "agent" }], false);
  const moved = canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);

  expect(await canvas.transactions.settled()).toBeFalse();
  expect(await moved).toBeFalse();
  expect(await canvas.transactions.settled()).toBeTrue();
});
