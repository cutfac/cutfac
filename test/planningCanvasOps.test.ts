import { expect, test } from "bun:test";

import { Option, Result, Schema } from "effect";

import { CreativeRequest } from "../src/core/creative.ts";
import {
  applyCanvasOps,
  CanvasReference,
  placeRows,
  ROW_STEP,
  rowOf,
  rowsOf,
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
