import { expect, test } from "bun:test";

import { rowSize } from "../src/core/canvasLayout.ts";
import {
  DUPLICATE_GAP,
  duplicatePlace,
  itemSize,
  stackBelow,
  temporaryRowPlace,
} from "../src/core/canvasPlace.ts";
import { ROW_STEP } from "../src/core/planningCanvas.ts";

const size = rowSize(2);

test("a duplicate clears a box and an overlapping arrow by moving its origin, not its terminals", () => {
  const source = { id: "row", x: 0, y: 0, ...size };
  const box = { id: "box", kind: "rect", x: 20, y: ROW_STEP, w: 80, h: 30 } as const;

  const arrow = {
    id: "arrow",
    kind: "arrow",
    x: size.width + 40,
    y: ROW_STEP + 40,
    start: { x: -100, y: -60 },
    end: { x: -60, y: -20 },
  } as const;

  const beside = { ...arrow, id: "beside", x: 10, start: { x: -120, y: -60 } };

  const items = [box, arrow, beside].map((item) => ({
    id: item.id,
    x: item.x,
    y: item.y,
    ...itemSize(item),
  }));

  expect(duplicatePlace(items, source).moves).toEqual([
    { id: box.id, x: box.x, y: ROW_STEP * 2 },
    { id: arrow.id, x: arrow.x, y: ROW_STEP * 2 + 60 },
  ]);
});

test("stacking rows places each one directly below the previous row in the source column", () => {
  const source = { id: "row-src", x: 100, y: 20, ...size };
  const far = { id: "far", x: 2000, y: 900, width: 240, height: 176 };
  const step = size.height + DUPLICATE_GAP;
  const { places, moves } = stackBelow([source, far], source, [size, size, size]);

  expect(places).toEqual([
    { x: 100, y: 20 + step },
    { x: 100, y: 20 + step * 2 },
    { x: 100, y: 20 + step * 3 },
  ]);
  expect(moves).toEqual([]);
  expect(duplicatePlace([source, far], source)).toEqual({ place: places[0]!, moves: [] });
});

test("stacking rows moves items in the column below them by the whole stack and leaves others", () => {
  const source = { id: "row-src", x: 0, y: 0, ...size };
  const step = size.height + DUPLICATE_GAP;
  const stackBottom = step * 2 + size.height;

  const overlapping = { id: "overlap", x: 10, y: step - 40, width: 200, height: 176 };
  const below = { id: "below", x: 0, y: 900, width: 240, height: 176 };
  const beside = { id: "beside", x: size.width + 80, y: 900, width: 240, height: 176 };
  const above = { id: "above", x: 0, y: -400, width: 240, height: 176 };

  const { places, moves } = stackBelow([source, overlapping, below, beside, above], source, [
    size,
    size,
  ]);

  expect(places).toEqual([
    { x: 0, y: step },
    { x: 0, y: step * 2 },
  ]);
  expect(moves).toEqual([
    { id: "overlap", x: 10, y: stackBottom + DUPLICATE_GAP },
    { id: "below", x: 0, y: below.y + step * 2 },
  ]);
});

test("a temporary row sits one row above the topmost canvas item", () => {
  expect(temporaryRowPlace([])).toEqual({ x: 0, y: -ROW_STEP });
  expect(
    temporaryRowPlace([
      { x: 20, y: 0 },
      { x: 0, y: 300 },
    ]),
  ).toEqual({ x: 0, y: -ROW_STEP });
  expect(temporaryRowPlace([{ x: 0, y: -120 }])).toEqual({ x: 0, y: -120 - ROW_STEP });

  const line = {
    id: "line",
    kind: "line",
    x: 0,
    y: 30,
    start: { x: 0, y: 0 },
    end: { x: 80, y: -150 },
  } as const;

  expect(temporaryRowPlace([line]).y).toBe(-120 - ROW_STEP);
});

test("an item straddling the source's bottom edge moves below the copy with a gap instead of overlapping it", () => {
  const source = { id: "row-src", x: 0, y: 0, ...size };
  const straddle = { id: "straddle", x: 10, y: size.height - 12, width: 240, height: 176 };

  const { place, moves } = duplicatePlace([source, straddle], source);
  const copyBottom = place.y + size.height;

  expect(moves).toEqual([{ id: "straddle", x: 10, y: copyBottom + DUPLICATE_GAP }]);
});
