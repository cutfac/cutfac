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
  duplicateFrame,
  duplicatePlace,
  insertIndex,
  insertShot,
  insideRow,
  itemSize,
  MAX_READABLE_FONT,
  moveShot,
  NOTE_FONT,
  NOTE_HEIGHT,
  NOTE_WIDTH,
  NOTE_LABEL_FONT,
  NOTE_LABEL_MIN_SCREEN_FONT,
  NOTE_MIN_SCREEN_FONT,
  newItemsToFrame,
  placeFreeItem,
  readableFontSize,
  reconcileLooseDrop,
  ROW_PAD,
  ROW_TITLE_FONT,
  ROW_TITLE_MIN_SCREEN_FONT,
  reorderIndex,
  rowSize,
  temporaryRowPlace,
  viewportCenter,
  visibleRect,
  type SizedItem,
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

test("an unacknowledged loose cut is withdrawn unless a reload confirms its removal", () => {
  const row = [{ id: "original" }, { id: "inserted" }, { id: "later" }];
  const withdraw = { kind: "withdraw" as const, shots: [{ id: "original" }, { id: "later" }] };

  expect(reconcileLooseDrop(row, "inserted", "loose", undefined)).toEqual(withdraw);
  expect(reconcileLooseDrop(row, "inserted", "loose", [{ id: "loose" }])).toEqual(withdraw);
  expect(reconcileLooseDrop(row, "inserted", "loose", [])).toEqual({ kind: "confirmed" });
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

test("a new note crowded out of every nearby spot still lands inside the viewport", () => {
  const note = defaultItemSize("note");
  const viewport = { x: 0, y: 0, zoom: 1 };
  const view = { width: 800, height: 600 };
  const center = viewportCenter(viewport, view.width, view.height, note);
  const stepX = note.width + 24;
  const stepY = note.height + 24;
  const occupied: Box[] = [];

  for (let dx = -13; dx <= 13; dx++) {
    for (let dy = -13; dy <= 13; dy++) {
      occupied.push({ x: center.x + dx * stepX, y: center.y + dy * stepY, ...note });
    }
  }

  const place = placeFreeItem(viewport, view, note, occupied);
  const rect = { ...place, ...note };

  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(view.width);
  expect(rect.y + rect.height).toBeLessThanOrEqual(view.height);
});

test("only new items whose center is outside the visible view need framing", () => {
  const visible = { x: 0, y: 0, width: 800, height: 600 };

  const items: SizedItem[] = [
    { id: "row:row-1", x: 0, y: 0, width: 400, height: 392 },
    { id: "row:row-2", x: 1000, y: 0, width: 400, height: 392 },
    { id: "free:note-1", x: 100, y: 100, width: 240, height: 176 },
    { id: "free:note-2", x: 700, y: 100, width: 240, height: 176 },
    { id: "free:note-3", x: 650, y: 500, width: 240, height: 176 },
  ];

  const previous = new Set(["row:row-1", "free:gone"]);

  expect(newItemsToFrame(previous, items, visible)).toEqual(["row:row-2", "free:note-2"]);
});

test("a new note in a fractional, zoomed view lands on whole coordinates inside the view", () => {
  const note = defaultItemSize("note");
  const viewport = { x: -100.75, y: -50.25, zoom: 1.25 };
  const view = { width: 950, height: 900 };

  const occupied: Box[] = [
    { x: 0, y: 0, width: 550, height: 900 },
    { x: 2000, y: 300, width: 240, height: 176 },
  ];

  const place = placeFreeItem(viewport, view, note, occupied);
  const visible = visibleRect(viewport, view);

  expect(Number.isInteger(place.x)).toBe(true);
  expect(Number.isInteger(place.y)).toBe(true);
  expect(place.x).toBeGreaterThanOrEqual(visible.x);
  expect(place.x + note.width).toBeLessThanOrEqual(visible.x + visible.width);
  expect(place.y).toBeGreaterThanOrEqual(visible.y);
  expect(place.y + note.height).toBeLessThanOrEqual(visible.y + visible.height);
  expect(occupied.every((rect) => !overlaps({ ...place, ...note }, rect))).toBe(true);
});

const covers = (outer: Box, inner: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

test("duplicating frames moved notes that were visible before, at their new positions", () => {
  const source = { id: "row-src", x: 0, y: 0, ...rowSize(2) };
  const copy = { id: "row-copy", x: 0, y: source.height + DUPLICATE_GAP, ...rowSize(2) };
  const before = { x: 40, y: source.height + 20, width: NOTE_WIDTH, height: NOTE_HEIGHT };
  const after = { ...before, y: copy.y + copy.height + DUPLICATE_GAP };
  const visible = { x: -50, y: -50, width: 1400, height: 1200 };
  const viewport = { width: 1400, height: 1200 };

  expect(covers({ x: 0, y: 0, width: source.width, height: copy.y + copy.height }, after)).toBe(
    false,
  );

  const frame = duplicateFrame({
    source,
    copy,
    moved: [{ id: "note-1", before, after }],
    visible,
    viewport,
    zoom: 1,
    minZoom: 0.66,
  });

  expect(covers(frame.bounds, after)).toBe(true);
  expect(frame.maxZoom).toBe(1);
  expect(frame.minZoom).toBe(0.66);
});

test("a moved item counts as visible only when its center was in view before the duplicate", () => {
  const source = { id: "row-src", x: 0, y: 0, ...rowSize(2) };
  const copy = { id: "row-copy", x: 0, y: source.height + DUPLICATE_GAP, ...rowSize(2) };
  const before = { x: 1390, y: source.height + 20, width: NOTE_WIDTH, height: NOTE_HEIGHT };
  const after = { ...before, x: 40, y: copy.y + copy.height + DUPLICATE_GAP };
  const visible = { x: 0, y: 0, width: 1500, height: 1200 };

  const frame = duplicateFrame({
    source,
    copy,
    moved: [{ id: "note-edge", before, after }],
    visible,
    viewport: { width: 1400, height: 1200 },
    zoom: 1,
    minZoom: 0.66,
  });

  expect(covers(frame.bounds, after)).toBe(false);
});

test("the fallback keeps a farther moved item that still fits when a nearer one doesn't", () => {
  const source = { id: "row-src", x: 0, y: 0, ...rowSize(2) };
  const copy = { id: "row-copy", x: 0, y: source.height + DUPLICATE_GAP, ...rowSize(2) };
  const visible = { x: -2000, y: -100, width: 6000, height: 2000 };
  const nearBefore = { x: -1300, y: 300, width: 2800, height: 100 };
  const farBefore = { x: 200, y: 1000, width: NOTE_WIDTH, height: NOTE_HEIGHT };

  const frame = duplicateFrame({
    source,
    copy,
    moved: [
      { id: "near", before: nearBefore, after: nearBefore },
      { id: "far", before: farBefore, after: farBefore },
    ],
    visible,
    viewport: { width: 900, height: 800 },
    zoom: 1,
    minZoom: 0.66,
  });

  expect(covers(frame.bounds, farBefore)).toBe(true);
  expect(covers(frame.bounds, nearBefore)).toBe(false);
});

test("a duplicate at a zoom below 0.66 keeps the current zoom instead of zooming in", () => {
  const source = { id: "row-src", x: 0, y: 0, ...rowSize(2) };
  const copy = { id: "row-copy", x: 0, y: source.height + DUPLICATE_GAP, ...rowSize(2) };
  const before = { x: 40, y: source.height + 20, width: NOTE_WIDTH, height: NOTE_HEIGHT };
  const after = { ...before, y: copy.y + copy.height + DUPLICATE_GAP };

  const frame = duplicateFrame({
    source,
    copy,
    moved: [{ id: "note-1", before, after }],
    visible: { x: -50, y: -50, width: 1400, height: 1200 },
    viewport: { width: 1400, height: 1200 },
    zoom: 0.5,
    minZoom: 0.66,
  });

  expect(frame.minZoom).toBe(0.5);
  expect(frame.maxZoom).toBe(0.5);
  expect(covers(frame.bounds, after)).toBe(true);
});

test("a duplicate drops far moved notes to stay at readable zoom, framing the nearest ones", () => {
  const source = { id: "row-src", x: 0, y: 0, ...rowSize(2) };
  const copy = { id: "row-copy", x: 0, y: source.height + DUPLICATE_GAP, ...rowSize(2) };
  const nearBefore = { x: 40, y: source.height + 20, width: NOTE_WIDTH, height: NOTE_HEIGHT };
  const nearAfter = { ...nearBefore, y: copy.y + copy.height + DUPLICATE_GAP };
  const farBefore = { x: 3000, y: 40, width: NOTE_WIDTH, height: NOTE_HEIGHT };
  const farAfter = { ...farBefore, y: 900 };
  const visible = { x: -50, y: -50, width: 3600, height: 1400 };
  const viewport = { width: 900, height: 800 };

  const frame = duplicateFrame({
    source,
    copy,
    moved: [
      { id: "note-far", before: farBefore, after: farAfter },
      { id: "note-near", before: nearBefore, after: nearAfter },
    ],
    visible,
    viewport,
    zoom: 1,
    minZoom: 0.66,
  });

  expect(covers(frame.bounds, nearAfter)).toBe(true);
  expect(covers(frame.bounds, farAfter)).toBe(false);
  expect(
    Math.min(viewport.width / frame.bounds.width, viewport.height / frame.bounds.height),
  ).toBeGreaterThanOrEqual(0.66);
});

test("the visible flow rect covers the viewport at its pan and zoom", () => {
  expect(visibleRect({ x: -200, y: -100, zoom: 2 }, { width: 800, height: 600 })).toEqual({
    x: 100,
    y: 50,
    width: 400,
    height: 300,
  });
});

test("a running request locks only cut drags while a layout-locking mode locks every move", () => {
  const base = {
    pan: false,
    comparing: false,
    editing: false,
    previewing: false,
    planLocked: false,
  };

  expect(canvasMoves(base)).toEqual({
    layoutLocked: false,
    row: true,
    free: true,
    cut: true,
    rowActions: true,
  });
  expect(canvasMoves({ ...base, planLocked: true })).toEqual({
    layoutLocked: false,
    row: true,
    free: true,
    cut: false,
    rowActions: true,
  });

  for (const lock of ["pan", "comparing", "editing", "previewing"] as const)
    expect(canvasMoves({ ...base, [lock]: true })).toEqual({
      layoutLocked: true,
      row: false,
      free: false,
      cut: false,
      rowActions: lock !== "pan",
    });
});

test("row header actions stay clickable while editing, comparing or previewing, but not with the hand tool", () => {
  const base = {
    pan: false,
    comparing: false,
    editing: false,
    previewing: false,
    planLocked: false,
  };

  for (const lock of ["editing", "comparing", "previewing"] as const)
    expect(canvasMoves({ ...base, [lock]: true }).rowActions).toBe(true);

  expect(canvasMoves({ ...base, pan: true }).rowActions).toBe(false);
});
