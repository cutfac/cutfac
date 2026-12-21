import { expect, test } from "bun:test";

import { MAX_HISTORY } from "../web/src/components/editor/canvas-history.ts";
import { removal } from "./canvasGestures.ts";
import { board, cutBoard, note, rect } from "./canvasHistorySupport.ts";

const move = (id: string, x: number) => [{ op: "move", id, x, y: 0 } as const];

const movedFrom = (id: string, x: number, rev: number) => [
  { op: "move", id, x, y: 0, expected: { rev } } as const,
];

test("an undo pressed before another item opened leaves that item's history alone", async () => {
  const { cuts, canvas, plan } = cutBoard([note("a")]);
  canvas.store.open("first");
  canvas.history.own();
  const release = canvas.hold();
  const moved = canvas.history.commit(move("a", 50));
  const undone = canvas.history.undo();

  canvas.store.open("second");
  cuts.update("s1", (figures) => [...figures, rect("r1")]);
  release();
  await Promise.all([moved, undone]);

  expect(plan().shots[0]?.figures).toEqual([rect("r1")]);
  expect(canvas.item("a")).toMatchObject({ x: 50 });
  expect(canvas.store.get().undo).toHaveLength(1);
});

test("move, undo, move: the undo lands between the two moves", async () => {
  const canvas = board([note("a")]);
  const release = canvas.hold();
  const first = canvas.history.commit(move("a", 10));
  const undone = canvas.history.undo();
  const second = canvas.history.commit(move("a", 20));

  release();
  await Promise.all([first, undone, second]);
  expect(canvas.item("a")).toMatchObject({ x: 20 });
  await canvas.history.undo();

  expect(canvas.item("a")).toMatchObject({ x: 0 });
  expect(canvas.store.get().redo).toHaveLength(1);
});

test("an undo pressed before a cut edit still undoes the canvas move it was pressed for", async () => {
  const { cuts, canvas, plan } = cutBoard([note("a")]);
  const release = canvas.hold();
  const moved = canvas.history.commit(move("a", 50));
  const undone = canvas.history.undo();

  cuts.update("s1", (figures) => [...figures, rect("r1")]);
  release();
  await Promise.all([moved, undone]);

  expect(canvas.item("a")).toMatchObject({ x: 0 });
  expect(plan().shots[0]?.figures).toEqual([rect("r1")]);
});

test("a cut edit made while a canvas step waits stays the newer step after the server answers", async () => {
  const { cuts, canvas, plan } = cutBoard([note("a")]);
  const release = canvas.hold();
  const moved = canvas.history.commit(move("a", 50));

  cuts.update("s1", (figures) => [...figures, rect("r1")]);
  release();
  await moved;
  await canvas.history.undo();

  expect(plan().shots[0]?.figures).toBeUndefined();
  expect(canvas.item("a")).toMatchObject({ x: 50 });
});

test("an undo pressed for a gesture the server refuses does nothing", async () => {
  const canvas = board([note("a"), note("b")]);

  await canvas.history.commit(move("b", 30));
  canvas.agent([{ op: "write", id: "a", text: "agent" }], false);
  const refused = canvas.history.commit(move("a", 50));
  const undone = canvas.history.undo();

  expect(await refused).toBeFalse();
  await undone;
  expect(canvas.item("b")).toMatchObject({ x: 30 });
  expect(canvas.item("a")).toMatchObject({ x: 0, text: "agent" });
  expect(canvas.skipped()).toBe(0);
});

test("an undo runs in its turn while new gestures keep arriving behind it", async () => {
  const canvas = board([note("a"), note("b")]);
  const order: string[] = [];

  await canvas.history.commit(move("a", 50));
  const release = canvas.hold();
  const first = canvas.history.commit(move("b", 1)).then(() => order.push("b1"));
  const undone = canvas.history.undo().then(() => order.push("undo"));

  const later = [2, 3, 4, 5].map((x) =>
    canvas.history.commit(move("b", x)).then(() => order.push(`b${x}`)),
  );

  release();
  await Promise.all([first, undone, ...later]);

  expect(order).toEqual(["b1", "undo", "b2", "b3", "b4", "b5"]);
  expect(canvas.item("b")).toMatchObject({ x: 5 });
});

test("a gesture the server refuses or finds unchanged keeps the redo steps", async () => {
  const canvas = board([note("a"), note("b")]);

  await canvas.history.commit(move("a", 50));
  await canvas.history.undo();
  expect(await canvas.history.commit(move("a", 0))).toBeTrue();
  canvas.agent([{ op: "write", id: "b", text: "agent" }], false);
  expect(await canvas.history.commit(move("b", 40))).toBeFalse();
  await canvas.history.redo();

  expect(canvas.item("a")).toMatchObject({ x: 50 });
});

test("a refused gesture on a full history evicts no step", async () => {
  const canvas = board([note("a"), note("b")]);

  for (let x = 1; x <= MAX_HISTORY; x += 1) await canvas.history.commit(move("a", x));
  const oldest = canvas.store.get().undo[0];

  canvas.agent([{ op: "write", id: "b", text: "agent" }], false);
  expect(await canvas.history.commit(move("b", 40))).toBeFalse();

  expect(canvas.store.get().undo).toHaveLength(MAX_HISTORY);
  expect(canvas.store.get().undo[0]).toBe(oldest);
});

test("steps still waiting for the server never push answered ones off a full history", async () => {
  const canvas = board([note("a"), note("b")]);

  for (let x = 1; x <= MAX_HISTORY; x += 1) await canvas.history.commit(move("a", x));
  const second = canvas.store.get().undo[1];
  const read = canvas.shown("b")?.rev ?? 0;

  canvas.agent([{ op: "write", id: "b", text: "agent" }], false);
  const release = canvas.hold();
  const landed = canvas.history.commit(move("a", 500));
  const refused = canvas.history.commit(movedFrom("b", 40, read));

  release();
  expect([await landed, await refused]).toEqual([true, false]);

  expect(canvas.store.get().undo).toHaveLength(MAX_HISTORY);
  expect(canvas.store.get().undo[0]).toBe(second);
});

for (const [outcome, lands] of [
  ["lands", true],
  ["is refused", false],
] as const) {
  test(`a redo pressed after a new gesture is ${lands ? "dropped" : "kept"} when that gesture ${outcome}`, async () => {
    const canvas = board([note("a"), note("b")]);

    await canvas.history.commit(move("a", 50));
    await canvas.history.undo();

    const read = canvas.shown("b")?.rev ?? 0;

    if (!lands) canvas.agent([{ op: "write", id: "b", text: "agent" }], false);
    const release = canvas.hold();
    const gesture = canvas.history.commit(movedFrom("b", 30, read));
    const redone = canvas.history.redo();

    release();
    expect(await gesture).toBe(lands);
    await redone;

    expect(canvas.item("a")).toMatchObject({ x: lands ? 0 : 50 });
    expect(canvas.store.get().redo).toEqual([]);
  });
}

test("a cut edit made after a redo was pressed doesn't cancel that redo", async () => {
  const { cuts, canvas, plan } = cutBoard([note("n")]);

  await canvas.history.commit(move("n", 11));
  const release = canvas.hold();
  const undone = canvas.history.undo();
  const redone = canvas.history.redo();

  expect(cuts.update("s1", () => [rect("foo")])).toBeTrue();
  release();
  await Promise.all([undone, redone]);

  expect(canvas.item("n")).toMatchObject({ x: 11 });
  expect(await canvas.history.undo()).toBeTrue();
  expect(plan().shots[0]?.figures).toBeUndefined();
  expect(canvas.item("n")).toMatchObject({ x: 11 });
});

test("a row deletion made before a redo was pressed drops that redo once it lands", async () => {
  const main = { id: "main", kind: "row", version: "v1", x: 0, y: 0, rev: 1 } as const;
  const other = { id: "other", kind: "row", version: "v2", x: 0, y: 500, rev: 2 } as const;
  const canvas = board([note("n"), main, other]);

  await canvas.history.commit(move("n", 11));
  await canvas.history.undo();
  const release = canvas.hold();
  const removed = canvas.history.commit(removal(canvas, "other"));
  const redone = canvas.history.redo();

  release();

  expect(await removed).toBeTrue();
  await redone;
  expect(canvas.item("other")).toBeUndefined();
  expect(canvas.item("n")).toMatchObject({ x: 0 });
  expect(canvas.store.get().redo).toEqual([]);
});
