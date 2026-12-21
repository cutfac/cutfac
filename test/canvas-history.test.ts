import { expect, test } from "bun:test";

import { Option } from "effect";

import type { CanvasItem, CanvasOp } from "../src/core/planningCanvas.ts";
import { historyStore } from "../web/src/components/editor/canvas-history.ts";
import { withShotFigures } from "../web/src/components/editor/shot-figures.ts";
import { board, cutBoard, note, rect } from "./canvasHistorySupport.ts";

const row: CanvasItem = { id: "main", kind: "row", x: 0, y: 0, version: "v1" };

test("a refused gesture resolves false and leaves no undo step", async () => {
  const canvas = board([note("a")]);
  const retyped: CanvasItem = { id: "a", kind: "rect", x: 0, y: 0, w: 10, h: 10 };

  expect(await canvas.history.commit([{ op: "put", item: retyped }])).toBeFalse();
  expect(canvas.store.get().undo).toEqual([]);
});

test("a write after a change this window has not seen is refused and records nothing", async () => {
  const canvas = board([note("a")]);

  canvas.agent([{ op: "write", id: "a", text: "agent" }], false);
  expect(await canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }])).toBeFalse();
  expect(canvas.item("a")).toMatchObject({ x: 0, text: "agent" });
  expect(canvas.store.get().undo).toEqual([]);
});

test("a write guarded on a rev this window never saw leaves no step to revert it", async () => {
  const canvas = board([note("a")]);

  canvas.agent([{ op: "write", id: "a", text: "agent" }], false);
  const rev = canvas.item("a")?.rev ?? 0;

  expect(
    await canvas.history.commit([{ op: "put", item: note("a", 50, "agent"), expected: { rev } }]),
  ).toBeTrue();
  expect(canvas.store.get().undo).toEqual([]);
});

test("undo leaves an item alone once an agent changed it", async () => {
  const canvas = board([note("a")]);

  await canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);
  canvas.agent([{ op: "write", id: "a", text: "agent" }]);
  const sent = canvas.requests.length;
  await canvas.history.undo();

  expect(canvas.skipped()).toBe(1);
  expect(canvas.requests.length).toBe(sent);
  expect(canvas.item("a")).toMatchObject({ x: 50, text: "agent" });
});

test("undo never brings back an item another writer deleted unseen", async () => {
  const canvas = board([note("a")]);

  await canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);
  canvas.agent([{ op: "remove", id: "a" }], false);
  await canvas.history.undo();

  expect(canvas.ids()).toBe("");
  expect(canvas.refusals()).toEqual(["That item changed on the board."]);
});

test("undo never removes an identical item another writer re-created", async () => {
  const canvas = board([]);

  await canvas.history.commit([{ op: "add", item: note("n", 10) }]);
  canvas.agent([{ op: "remove", id: "n" }]);
  canvas.agent([{ op: "add", item: note("n", 10) }]);
  await canvas.history.undo();

  expect(canvas.ids()).toBe("n");
  expect(canvas.skipped()).toBe(1);
});

test("undo and redo put a removed item back at its place, again and again", async () => {
  const canvas = board([note("a"), note("b"), note("c")]);
  const seen: string[] = [];

  await canvas.history.commit([{ op: "remove", id: "b" }]);

  for (const step of ["undo", "redo", "undo"] as const) {
    await canvas.history[step]();
    seen.push(canvas.ids());
  }

  expect(seen).toEqual(["abc", "ac", "abc"]);
  expect(canvas.skipped()).toBe(0);
});

for (const [side, ops] of [
  [
    "back",
    [
      { op: "put", item: note("c"), index: 0 },
      { op: "put", item: note("d"), index: 1 },
    ],
  ],
  [
    "front",
    [
      { op: "put", item: note("a"), index: 3 },
      { op: "put", item: note("b"), index: 3 },
    ],
  ],
] as const satisfies ReadonlyArray<readonly [string, readonly CanvasOp[]]>) {
  test(`two items sent to the ${side} undo and redo to the same stacking every time`, async () => {
    const canvas = board(["a", "b", "c", "d"].map((id) => note(id)));
    const seen: string[] = [];

    await canvas.history.commit(ops);
    expect(canvas.ids()).toBe("cdab");

    for (const step of ["undo", "redo", "undo", "redo"] as const) {
      await canvas.history[step]();
      seen.push(canvas.ids());
    }

    expect(seen).toEqual(["abcd", "cdab", "abcd", "cdab"]);
    expect(canvas.skipped()).toBe(0);
  });
}

test("undoing a move keeps the stacking that changed since", async () => {
  const canvas = board([note("a"), note("b"), note("c")]);

  await canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);
  canvas.agent([{ op: "put", item: canvas.item("c")!, index: 0 }]);
  await canvas.history.undo();

  expect(canvas.ids()).toBe("cab");
  expect(canvas.item("a")).toMatchObject({ x: 0 });
});

test("stacked moves of one item undo and redo step by step", async () => {
  const canvas = board([note("a")]);
  const x = () => canvas.item("a")?.x;
  const seen: Array<number | undefined> = [];

  await canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);
  await canvas.history.commit([{ op: "move", id: "a", x: 80, y: 0 }]);

  for (const step of ["undo", "undo", "redo", "redo", "undo"] as const) {
    await canvas.history[step]();
    seen.push(x());
  }

  expect(seen).toEqual([50, 0, 50, 80, 50]);
  expect(canvas.skipped()).toBe(0);
});

test("quick writes to one note undo as one step; a pause starts the next", async () => {
  const canvas = board([note("n")]);

  for (const [text, pause] of [
    ["H", 0],
    ["Hi", 1000],
    ["Hi!", 1000],
    ["Hi! there", 3000],
  ] as const) {
    canvas.later(pause);
    await canvas.history.commit([{ op: "write", id: "n", text }]);
  }

  await canvas.history.undo();
  expect(canvas.item("n")).toMatchObject({ text: "Hi!" });
  await canvas.history.undo();
  expect(canvas.item("n")).toMatchObject({ text: "" });
});

test("quick writes join by when they were typed, not when the server answered", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "write", id: "n", text: "H" }]);
  canvas.later(1000);
  const release = canvas.hold();
  const typed = canvas.history.commit([{ op: "write", id: "n", text: "Hi" }]);
  canvas.later(2000);
  release();
  await typed;
  await canvas.history.undo();

  expect(canvas.item("n")).toMatchObject({ text: "" });
});

test("quick writes around another writer's move stay two steps, and undo keeps the move", async () => {
  const canvas = board([note("n")]);

  await canvas.history.commit([{ op: "write", id: "n", text: "H" }]);
  canvas.agent([{ op: "move", id: "n", x: 90, y: 0 }]);
  canvas.later(500);
  await canvas.history.commit([{ op: "write", id: "n", text: "Hi" }]);
  await canvas.history.undo();
  expect(canvas.item("n")).toMatchObject({ text: "H", x: 90 });
  await canvas.history.undo();

  expect(canvas.item("n")).toMatchObject({ text: "H", x: 90 });
  expect(canvas.skipped()).toBe(1);
});

test("a step the server answers after another item opened lands in no history", async () => {
  const store = historyStore();
  store.open("first");
  const canvas = board([note("a")], { store });
  const release = canvas.hold();
  const moved = canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);

  store.open("second");
  release();
  expect(await moved).toBeTrue();
  expect(store.get().undo).toEqual([]);
});

test("a cut edit made while a canvas step waits for the server undoes first", async () => {
  const { cuts, canvas, plan } = cutBoard([note("a")]);
  const release = canvas.hold();
  const moved = canvas.history.commit([{ op: "move", id: "a", x: 50, y: 0 }]);

  cuts.update("s1", (figures) => [...figures, rect("r1")]);
  expect(canvas.store.get().undo).toHaveLength(2);
  const undone = canvas.history.undo();
  release();
  await Promise.all([moved, undone]);

  expect(plan().shots[0]?.figures).toBeUndefined();
  expect(canvas.item("a")).toMatchObject({ x: 50 });
});

test("undoing a figure's creation frees the arrows bound to it", async () => {
  const canvas = board([]);
  const box: CanvasItem = { id: "box", kind: "rect", x: 300, y: 0, w: 80, h: 60 };

  const pointer: CanvasItem = {
    id: "pointer",
    kind: "arrow",
    x: 0,
    y: 0,
    start: { x: 0, y: 10 },
    end: { x: 295, y: 10, bind: { to: "box" } },
  };

  await canvas.history.commit([{ op: "add", item: box }]);
  canvas.agent([{ op: "add", item: pointer }]);
  await canvas.history.undo();

  expect(canvas.ids()).toBe("pointer");
  expect(canvas.item("pointer")).toMatchObject({ kind: "arrow", end: { x: expect.any(Number) } });
  expect(canvas.item("pointer")).not.toHaveProperty("end.bind");
});

test("a write that removes a row leaves no undo step", async () => {
  const canvas = board([row, note("a")]);

  expect(
    await canvas.history.commit([
      { op: "move", id: "a", x: 50, y: 0 },
      { op: "remove", id: "main" },
    ]),
  ).toBeTrue();
  expect(canvas.store.get().undo).toEqual([]);
});

test("undoing a row move is refused once another writer moved the row unseen", async () => {
  const canvas = board([row]);

  await canvas.history.commit([{ op: "move", id: "main", x: 40, y: 0 }]);
  canvas.agent([{ op: "move", id: "main", x: 100, y: 0 }], false);
  await canvas.history.undo();

  expect(canvas.item("main")).toMatchObject({ x: 100 });
  expect(canvas.refusals()).toEqual(["That item changed on the board."]);
});

test("an in-cut undo is skipped when the cut's figures changed elsewhere", async () => {
  const { cuts, canvas, plan, edit } = cutBoard();

  cuts.update("s1", (figures) => [...figures, rect("r1")]);
  cuts.update("s2", (figures) => [...figures, rect("r2")]);
  edit(Option.getOrThrow(withShotFigures(plan(), "s2", [rect("r2", 0.5)])));
  await canvas.history.undo();
  expect(canvas.skipped()).toBe(1);
  expect(plan().shots[1]?.figures).toEqual([rect("r2", 0.5)]);
  await canvas.history.undo();
  expect(plan().shots[0]?.figures).toBeUndefined();
});

test("a cut's figures land on the latest plan, keeping a text edit made during the gesture", () => {
  const { cuts, plan, edit } = cutBoard();
  const update = cuts.update;
  const [first, second] = plan().shots;

  edit({ ...plan(), shots: [{ ...first!, line: "Typed meanwhile" }, second!] });
  expect(update("s1", () => [rect("r1")])).toBeTrue();
  expect(plan().shots[0]).toMatchObject({ line: "Typed meanwhile", figures: [rect("r1")] });
});

test("a cut moving out of its row takes no figure edit until the move lands", () => {
  const { cuts, plan } = cutBoard();
  const release = cuts.hold("s1");

  expect(cuts.update("s1", () => [rect("r1")])).toBeFalse();
  expect(cuts.update("s2", () => [rect("r2")])).toBeTrue();
  release();
  expect(cuts.update("s1", () => [rect("r1")])).toBeTrue();
  expect(plan().shots.map((shot) => shot.figures)).toEqual([[rect("r1")], [rect("r2")]]);
});

test("a cut's figures are refused while the plan is locked or once the cut is gone", () => {
  const { cuts, plan, lock } = cutBoard();

  lock(true);
  expect(cuts.update("s1", () => [rect("r1")])).toBeFalse();
  lock(false);
  expect(cuts.update("gone", () => [rect("r1")])).toBeFalse();
  expect(plan().shots.some((shot) => shot.figures !== undefined)).toBeFalse();
});
