import { expect, test } from "bun:test";

import { ROW_STEP } from "../src/core/planningCanvas.ts";
import {
  canvasMoves,
  CUT_GAP,
  CUT_HEIGHT,
  CUT_WIDTH,
  cutPosition,
  defaultItemSize,
  DUPLICATE_GAP,
  duplicatePlace,
  insertIndex,
  insertShot,
  insideRow,
  itemSize,
  MAX_READABLE_FONT,
  moveShot,
  NOTE_FONT,
  NOTE_LABEL_FONT,
  NOTE_LABEL_MIN_SCREEN_FONT,
  NOTE_MIN_SCREEN_FONT,
  placeFreeItem,
  readableFontSize,
  ROW_PAD,
  ROW_TITLE_FONT,
  ROW_TITLE_MIN_SCREEN_FONT,
  reorderIndex,
  rowSize,
  temporaryRowPlace,
  viewportCenter,
} from "../web/src/components/editor/canvas-board.ts";

test("row frames fit every cut in one horizontal line so the last cut is never clipped", () => {
  for (const count of [1, 2, 3, 5]) {
    const size = rowSize(count);

    const cuts = Array.from({ length: count }, (_, i) => ({
      ...cutPosition(i),
      width: CUT_WIDTH,
      height: CUT_HEIGHT,
    }));

    for (const [i, cut] of cuts.entries()) {
      expect(cut.x).toBeGreaterThanOrEqual(0);
      expect(cut.y).toBeGreaterThanOrEqual(0);
      expect(cut.x + cut.width).toBeLessThanOrEqual(size.width);
      expect(cut.y + cut.height).toBeLessThanOrEqual(size.height);
      expect(cut.y).toBe(cuts[0]!.y);

      const previous = cuts[i - 1];

      if (previous !== undefined) expect(cut.x).toBeGreaterThanOrEqual(previous.x + previous.width);
    }
  }

  expect(rowSize(0)).toEqual(rowSize(1));
});

test("a new item starts at the size the canvas lays it out at", () => {
  const shot = {
    id: "s1",
    sketch: "open",
    visual: "Platform",
    line: "Go",
    purpose: "Open",
    seconds: 2,
  };

  expect(defaultItemSize("note")).toEqual(
    itemSize({ id: "n", kind: "note", x: 0, y: 0, text: "" }),
  );
  expect(defaultItemSize("cut")).toEqual(itemSize({ id: "c", kind: "cut", x: 0, y: 0, shot }));
  expect(defaultItemSize("reference")).toEqual(
    itemSize({ id: "r", kind: "reference", x: 0, y: 0, path: "references/a.png" }),
  );
});

test("a point counts as inside a row only within the frame, header included", () => {
  const origin = { x: 100, y: 40 };
  const size = rowSize(2);
  const center = { x: origin.x + size.width / 2, y: origin.y + size.height / 2 };

  expect(insideRow(origin, 2, center)).toBe(true);
  expect(insideRow(origin, 2, { x: origin.x + 2, y: origin.y + 2 })).toBe(true);
  expect(insideRow(origin, 2, { x: origin.x - 1, y: center.y })).toBe(false);
  expect(insideRow(origin, 2, { x: origin.x + size.width + 1, y: center.y })).toBe(false);
  expect(insideRow(origin, 2, { x: center.x, y: origin.y + size.height + 1 })).toBe(false);
  expect(insideRow(origin, 2, { x: center.x, y: origin.y - 1 })).toBe(false);
});

const slotCenter = (i: number) => ({
  x: ROW_PAD + i * (CUT_WIDTH + CUT_GAP) + CUT_WIDTH / 2,
  y: 0,
});

test("reordering a cut snaps to the slot under the pointer and clamps at both ends", () => {
  const origin = { x: 0, y: 0 };
  const step = CUT_WIDTH + CUT_GAP;

  expect([0, 1, 2].map((i) => reorderIndex(slotCenter(i), origin, 3))).toEqual([0, 1, 2]);
  expect(reorderIndex({ x: -500, y: 0 }, origin, 3)).toBe(0);
  expect(reorderIndex({ x: 10_000, y: 0 }, origin, 3)).toBe(2);
  expect(reorderIndex({ x: slotCenter(0).x + step * 0.6, y: 0 }, origin, 3)).toBe(1);
  expect(moveShot(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  expect(moveShot(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  expect(moveShot(["a", "b"], 5, 0)).toEqual(["a", "b"]);
});

test("dropping a loose cut before or after a cut inserts it at that boundary", () => {
  const origin = { x: 0, y: 0 };
  const center0 = ROW_PAD + CUT_WIDTH / 2;
  const step = CUT_WIDTH + CUT_GAP;

  expect(insertIndex({ x: center0 - 20, y: 0 }, origin, 3)).toBe(0);
  expect(insertIndex({ x: center0 + 20, y: 0 }, origin, 3)).toBe(1);
  expect(insertIndex({ x: center0 + step, y: 0 }, origin, 3)).toBe(1);
  expect(insertIndex({ x: center0 + step + 20, y: 0 }, origin, 3)).toBe(2);
  expect(insertIndex({ x: 10_000, y: 0 }, origin, 3)).toBe(3);
  expect(insertIndex({ x: -500, y: 0 }, origin, 3)).toBe(0);
  expect(insertShot(["a", "b"], 1, "x")).toEqual(["a", "x", "b"]);
  expect(insertShot(["a"], 99, "x")).toEqual(["a", "x"]);
  expect(insertShot(["a"], -1, "x")).toEqual(["x", "a"]);
});

test("a temporary row sits above every item so an unplaced version covers nothing", () => {
  const items = [
    { x: 0, y: 0 },
    { x: 120, y: -300 },
    { x: 500, y: 120 },
  ];

  const place = temporaryRowPlace(items);

  expect(place).toEqual({ x: 0, y: -300 - ROW_STEP });
  expect(place.y + rowSize(1).height).toBeLessThan(-300);
  expect(temporaryRowPlace([]).y).toBe(-ROW_STEP);
});

test("a duplicated row lands directly below its source, not below the lowest item on the canvas", () => {
  const source = { id: "row-src", x: 100, y: 20, ...rowSize(2) };
  const far = { id: "far", x: 2000, y: 900, ...defaultItemSize("note") };

  const { place, moves } = duplicatePlace([source, far], source);

  expect(place).toEqual({ x: source.x, y: source.y + source.height + DUPLICATE_GAP });
  expect(moves).toEqual([]);
});

test("items overlapping or sitting below the new row's column move down to make room for it", () => {
  const source = { id: "row-src", x: 0, y: 0, ...rowSize(2) };

  const overlapping = {
    id: "note-overlap",
    x: 40,
    y: source.height + 20,
    ...defaultItemSize("note"),
  };

  const below = { id: "note-below", x: 10, y: 900, ...defaultItemSize("note") };
  const beside = { id: "note-beside", x: source.width + 80, y: 900, ...defaultItemSize("note") };
  const above = { id: "note-above", x: 0, y: -400, ...defaultItemSize("note") };

  const { place, moves } = duplicatePlace([source, overlapping, below, beside, above], source);
  const shift = source.height + DUPLICATE_GAP;
  const copyBottom = place.y + source.height;

  expect(place).toEqual({ x: 0, y: shift });
  expect(moves).toEqual([
    { id: "note-overlap", x: overlapping.x, y: copyBottom + DUPLICATE_GAP },
    { id: "note-below", x: below.x, y: below.y + shift },
  ]);
});

test("note, label and row title text stay readable on screen when zoomed out, up to the maximum", () => {
  for (const zoom of [0.62, 0.5, 0.42, 0.3]) {
    for (const [base, minScreen] of [
      [NOTE_FONT, NOTE_MIN_SCREEN_FONT],
      [NOTE_LABEL_FONT, NOTE_LABEL_MIN_SCREEN_FONT],
      [ROW_TITLE_FONT, ROW_TITLE_MIN_SCREEN_FONT],
    ] as const) {
      const size = readableFontSize(zoom, base, minScreen);

      expect(size).toBeGreaterThan(base);
      expect(size * zoom).toBeGreaterThanOrEqual(minScreen - 1e-6);
    }
  }

  expect(readableFontSize(1, NOTE_FONT, NOTE_MIN_SCREEN_FONT)).toBe(NOTE_FONT);
  expect(readableFontSize(0.1, NOTE_FONT, NOTE_MIN_SCREEN_FONT)).toBe(MAX_READABLE_FONT);
});

test("a new item centered in the viewport lands at the center at any zoom and pan", () => {
  const size = { width: 240, height: 176 };
  const viewport = { x: -200, y: -100, zoom: 2 };
  const place = viewportCenter(viewport, 800, 600, size);

  expect((place.x + size.width / 2) * viewport.zoom + viewport.x).toBe(400);
  expect((place.y + size.height / 2) * viewport.zoom + viewport.y).toBe(300);
  expect(viewportCenter({ x: 0, y: 0, zoom: 1 }, 800, 600, size)).toEqual({ x: 280, y: 212 });
});

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

test("a new note lands in free space instead of on top of the active row", () => {
  const note = defaultItemSize("note");
  const row = { x: 0, y: 0, width: 1200, height: rowSize(4).height };
  const place = placeFreeItem({ x: 0, y: 0, zoom: 1 }, { width: 800, height: 600 }, note, [row]);

  expect(overlaps({ ...place, ...note }, row)).toBe(false);
});

test("a new reference avoids a row and items already sitting in the nearest free spot", () => {
  const item = defaultItemSize("reference");
  const row = { x: 0, y: 0, width: 1200, height: rowSize(4).height };
  const nearest = placeFreeItem({ x: 0, y: 0, zoom: 1 }, { width: 800, height: 600 }, item, [row]);
  const occupied = [row, { ...nearest, ...item }];

  const place = placeFreeItem({ x: 0, y: 0, zoom: 1 }, { width: 800, height: 600 }, item, occupied);

  const rect = { ...place, ...item };

  expect(place).not.toEqual(nearest);
  expect(occupied.every((existing) => !overlaps(rect, existing))).toBe(true);
});

test("a running request locks only cut drags while a layout-locking mode locks every move", () => {
  const base = {
    pan: false,
    comparing: false,
    editing: false,
    previewing: false,
    planLocked: false,
  };

  expect(canvasMoves(base)).toEqual({ layoutLocked: false, row: true, free: true, cut: true });
  expect(canvasMoves({ ...base, planLocked: true })).toEqual({
    layoutLocked: false,
    row: true,
    free: true,
    cut: false,
  });

  for (const lock of ["pan", "comparing", "editing", "previewing"] as const)
    expect(canvasMoves({ ...base, [lock]: true })).toEqual({
      layoutLocked: true,
      row: false,
      free: false,
      cut: false,
    });
});
