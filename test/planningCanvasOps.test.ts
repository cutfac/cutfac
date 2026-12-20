import { expect, test } from "bun:test";

import { Option, Result, Schema } from "effect";

import { CreativeRequest } from "../src/core/creative.ts";
import { Planning } from "../src/core/planning.ts";
import {
  applyCanvasOps,
  CanvasReference,
  placeRows,
  ROW_STEP,
  rowOf,
  rowsOf,
  type CanvasOp,
  type PlanningCanvas,
} from "../src/core/planningCanvas.ts";

const note = (id: string, text = id, x = 0, y = 0) => ({
  id,
  kind: "note" as const,
  x,
  y,
  text,
});

const canvasRow = (id: string, version: string, x = 0, y = 0) => ({
  id,
  kind: "row" as const,
  x,
  y,
  version,
});

const versions = [
  { id: "v1", value: { kind: "board" } },
  { id: "v2", parent: "v1", value: { kind: "board" } },
  { id: "v3", parent: "v2", value: { kind: "board" } },
];

const box = { id: "box", kind: "rect", x: 10, y: 20, w: 80, h: 60 } as const;

test("put preserves the stack on replacement and stamps an explicit change in stacking order", () => {
  const canvas: PlanningCanvas = { items: [note("a"), note("b")] };

  const inserted = Result.getOrThrow(
    applyCanvasOps(
      canvas,
      [{ op: "put", item: box, index: 1, expected: { absent: true } }],
      versions,
      4,
    ),
  );

  expect(inserted.items).toEqual([note("a"), { ...box, rev: 4 }, note("b")]);
  const wider = { ...box, w: 110 };

  const replaced = Result.getOrThrow(
    applyCanvasOps(inserted, [{ op: "put", item: wider, expected: { rev: 4 } }], versions, 5),
  );

  expect(replaced.items).toEqual([note("a"), { ...wider, rev: 5 }, note("b")]);

  const toFront = [{ op: "put", item: wider, index: 99 }] as const;
  const moved = Result.getOrThrow(applyCanvasOps(replaced, toFront, versions, 6));
  expect(moved.items).toEqual([note("a"), note("b"), { ...wider, rev: 6 }]);
  expect(Result.getOrThrow(applyCanvasOps(moved, toFront, versions, 7))).toBe(moved);
});

test("put cannot create or overwrite a row, or reuse an id for another item kind", () => {
  const canvas = { items: [canvasRow("main", "v1"), box] };

  for (const item of [
    canvasRow("second", "v2"),
    note("main"),
    note("box"),
    { ...box, kind: "ellipse" as const },
  ]) {
    const result = applyCanvasOps(canvas, [{ op: "put", item }], versions);
    expect(Result.getOrThrow(Result.flip(result)).conflict).toBe(false);
  }
});

test("guarded put, remove, move and write distinguish an absent item from an unstamped one and reject stale revisions", () => {
  const canvas = {
    items: [note("old"), { ...box, rev: 5 }, { ...canvasRow("main", "v1"), rev: 3 }],
  };

  const stale: CanvasOp[] = [
    { op: "put", item: box, expected: { rev: 4 } },
    { op: "put", item: box, expected: { absent: true } },
    { op: "put", item: note("gone"), expected: { rev: 0 } },
    { op: "remove", id: "box", expected: { rev: 4 } },
    { op: "remove", id: "old", expected: { absent: true } },
    { op: "remove", id: "gone", expected: { rev: 0 } },
    { op: "move", id: "box", x: 1, y: 1, expected: { rev: 4 } },
    { op: "move", id: "main", x: 1, y: 1, expected: { rev: 2 } },
    { op: "move", id: "gone", x: 1, y: 1, expected: { rev: 0 } },
    { op: "write", id: "old", text: "new", expected: { rev: 1 } },
    { op: "write", id: "gone", text: "new", expected: { rev: 0 } },
  ];

  for (const op of stale) {
    const result = applyCanvasOps(canvas, [op], versions);
    expect(Result.getOrThrow(Result.flip(result))).toEqual({
      conflict: true,
      message: "That item changed on the board.",
    });
  }

  const guarded = applyCanvasOps(
    canvas,
    [
      { op: "remove", id: "old", expected: { rev: 0 } },
      { op: "move", id: "main", x: 40, y: 0, expected: { rev: 3 } },
      { op: "move", id: "box", x: 1, y: 2, expected: { rev: 5 } },
    ],
    versions,
  );

  expect(Result.getOrThrow(guarded).items).toEqual([
    { ...box, x: 1, y: 2, rev: 5 },
    { ...canvasRow("main", "v1", 40), rev: 3 },
  ]);
});

test("planning.json keeps canvas labels, bindings and the relative ends of a moved arrow", () => {
  const arrow = {
    id: "pointer",
    kind: "arrow",
    x: 1,
    y: 2,
    start: { x: 0, y: 25, bind: { to: box.id, at: { x: 0.2, y: 0.7 }, exact: true } },
    end: { x: 80, y: 0, bind: { to: { row: "main", cut: "opening" } } },
    text: "Go",
    bend: -12,
    color: "red",
  } as const;

  const canvas = Result.getOrThrow(
    applyCanvasOps(
      { items: [box] },
      [
        { op: "put", item: arrow },
        { op: "move", id: arrow.id, x: 30, y: -20 },
      ],
      versions,
      9,
    ),
  );

  const json = Schema.fromJsonString(Planning);

  const written = Schema.encodeSync(json)({
    version: 1,
    created: "",
    versions: [],
    drafts: [],
    canvas,
  });

  const read = Schema.decodeSync(json)(written);
  expect(read.canvas?.items).toEqual([box, { ...arrow, x: 30, y: -20, rev: 9 }]);
});

test("applyCanvasOps returns the same canvas object when no op changes it", () => {
  const canvas: PlanningCanvas = { items: [canvasRow("main", "v1"), note("n1", "text", 5, 6)] };

  const next = Result.getOrThrow(
    applyCanvasOps(canvas, [{ op: "remove", id: "missing" }], versions),
  );

  expect(next).toBe(canvas);
});

test("moving or writing identical values leaves the canvas object unchanged", () => {
  const canvas: PlanningCanvas = { items: [canvasRow("main", "v1"), note("n1", "text", 5, 6)] };

  const next = Result.getOrThrow(
    applyCanvasOps(
      canvas,
      [
        { op: "move", id: "n1", x: 5, y: 6 },
        { op: "write", id: "n1", text: "text" },
      ],
      versions,
    ),
  );

  expect(next).toBe(canvas);
});

test("rowOf finds a row by explicit id and by lineage of its version", () => {
  const canvas: PlanningCanvas = { items: [canvasRow("main", "v1"), canvasRow("next", "v2")] };

  expect(Option.getOrUndefined(rowOf(canvas, versions, { row: "next" }))?.id).toBe("next");
  expect(Option.getOrUndefined(rowOf(canvas, versions, { row: "next", base: "v1" }))?.id).toBe(
    "next",
  );
  expect(Option.isNone(rowOf(canvas, versions, { row: "missing", base: "v1" }))).toBe(true);
  expect(Option.getOrUndefined(rowOf(canvas, versions, { base: "v2" }))?.id).toBe("next");
  expect(Option.isNone(rowOf(canvas, versions, { base: "v3" }))).toBe(true);
});

test("placeRows adds rows below the canvas and skips versions already on a row", () => {
  const canvas: PlanningCanvas = { items: [canvasRow("main", "v1"), note("n1", "text")] };

  const placed = placeRows(canvas, [
    { id: "row-v1", version: "v1" },
    { id: "row-v2", version: "v2" },
  ]);

  expect(rowsOf(placed).map((item) => [item.id, item.version])).toEqual([
    ["main", "v1"],
    ["row-v2", "v2"],
  ]);
  expect(rowsOf(placed).find((entry) => entry.id === "row-v2")?.y).toBe(ROW_STEP);
  expect(
    placeRows(placed, [
      { id: "row-v1", version: "v1" },
      { id: "row-v2", version: "v2" },
    ]),
  ).toBe(placed);
});

test("placeRows skips a second row with the same id", () => {
  const canvas: PlanningCanvas = { items: [canvasRow("main", "v1")] };

  const placed = placeRows(canvas, [
    { id: "row-long", version: "v2" },
    { id: "row-long", version: "v3" },
  ]);

  expect(rowsOf(placed).map((item) => [item.id, item.version])).toEqual([
    ["main", "v1"],
    ["row-long", "v2"],
  ]);
});

test("placeRows stops at the 400 item cap", () => {
  const near: PlanningCanvas = {
    items: [
      canvasRow("main", "v1"),
      ...Array.from({ length: 398 }, (_, i) => note(`n${i}`, "", i)),
    ],
  };

  const capped = placeRows(near, [
    { id: "row-v2", version: "v2" },
    { id: "row-v3", version: "v3" },
  ]);

  expect(capped.items).toHaveLength(400);
  expect(rowsOf(capped).map((item) => item.id)).toEqual(["main", "row-v2"]);
  expect(placeRows(capped, [{ id: "row-v4", version: "v4" }])).toBe(capped);
});

test("a canvas reference path only accepts clean segments under references/", () => {
  const decode = Schema.decodeUnknownOption(CanvasReference);
  const reference = (path: string) => decode({ id: "r", kind: "reference", x: 0, y: 0, path });

  for (const path of ["references/logo.png", "references/photos/2024/b.jpg"])
    expect(Option.isSome(reference(path))).toBe(true);

  for (const path of [
    "references/../item.yaml",
    "references/a/../b",
    "references/\n../b",
    "references/a\n..",
    "references//a",
    "references/./a",
    "references/a/",
    "other/a",
    "references/a\\b",
    "references/a\u0000b",
  ])
    expect(Option.isNone(reference(path))).toBe(true);
});

test("canvas ops stamp added, moved, written and shown items and keep untouched items", () => {
  const untouched = note("keep", "text", 0, 0);
  const main = canvasRow("main", "v1");
  const noteItem = note("n1", "text", 1, 2);
  const canvas: PlanningCanvas = { items: [untouched, main, noteItem] };

  const next = Result.getOrThrow(
    applyCanvasOps(
      canvas,
      [
        { op: "add", item: note("n2", "new", 3, 4) },
        { op: "move", id: "n1", x: 5, y: 6 },
        { op: "write", id: "n1", text: "later" },
        { op: "show", id: "main", version: "v2", expected: "v1" },
      ],
      versions,
      7,
    ),
  );

  expect(next.items.find((item) => item.id === "keep")).toBe(untouched);
  expect(next.items.find((item) => item.id === "n1")).toMatchObject({
    x: 5,
    y: 6,
    text: "later",
    rev: 7,
  });
  expect(next.items.find((item) => item.id === "n2")).toMatchObject({ rev: 7 });
  expect(next.items.find((item) => item.id === "main")).toMatchObject({
    version: "v2",
    rev: 7,
  });
});

test("placeRows stamps new rows with the planning revision", () => {
  const canvas: PlanningCanvas = { items: [canvasRow("main", "v1")] };

  const placed = placeRows(canvas, [{ id: "row-v2", version: "v2" }], 9);

  expect(placed.items.find((item) => item.id === "row-v2")).toMatchObject({ rev: 9 });
  expect(placed.items.find((item) => item.id === "main")).toBe(canvas.items[0]);
});

test("only production requests may name a canvas row", () => {
  const plan = {
    title: "Return",
    why: "Waiting",
    shots: [{ sketch: "", visual: "Open", line: "", purpose: "Start", seconds: 1 }],
  };

  const decode = Schema.decodeUnknownOption(CreativeRequest);

  expect(Option.isNone(decode({ kind: "board", plan, row: "main" }))).toBe(true);
  expect(Option.isSome(decode({ kind: "produce", plan, row: "main" }))).toBe(true);
});
