import { expect, test } from "bun:test";

import {
  defaultItemSize,
  placeFreeItem,
  visibleRect,
} from "../web/src/components/editor/canvas-board.ts";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const viewport = { x: 0, y: 0, zoom: 1 };

const view = { width: 800, height: 600 };

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

const covers = (outer: Box, inner: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

test("a pointer anchor centers a new note at the pointer and clamps it inside view", () => {
  const note = defaultItemSize("note");
  const anchor = { x: 400, y: 300 };

  expect(placeFreeItem(viewport, view, note, [], 24, anchor)).toEqual({
    x: anchor.x - note.width / 2,
    y: anchor.y - note.height / 2,
  });
  expect(placeFreeItem(viewport, view, note, [], 24, { x: 790, y: 590 })).toEqual({
    x: view.width - note.width,
    y: view.height - note.height,
  });
});

test("a pointer anchor over an existing row lands at the nearest clear spot inside view", () => {
  const note = defaultItemSize("note");
  const row = { x: 100, y: 150, width: 500, height: 200 };
  const anchor = { x: 400, y: 300 };
  const place = placeFreeItem(viewport, view, note, [row], 24, anchor);
  const rect = { ...place, ...note };

  expect(place).not.toEqual({
    x: anchor.x - note.width / 2,
    y: anchor.y - note.height / 2,
  });
  expect(overlaps(rect, row)).toBe(false);
  expect(covers(visibleRect(viewport, view), rect)).toBe(true);
});

test("a pointer anchor outside the visible viewport falls back to viewport center", () => {
  const note = defaultItemSize("note");
  const center = placeFreeItem(viewport, view, note, []);

  expect(placeFreeItem(viewport, view, note, [], 24, { x: -10, y: 300 })).toEqual(center);
  expect(placeFreeItem(viewport, view, note, [], 24, { x: 400, y: 601 })).toEqual(center);
});

test("a left-edge anchor finds the clear gap between full-height obstacles", () => {
  const note = defaultItemSize("note");

  const obstacles = [
    { x: 0, y: 0, width: 250, height: view.height },
    { x: 550, y: 0, width: 250, height: view.height },
  ];

  const place = placeFreeItem(viewport, view, note, obstacles, 24, { x: 0, y: 300 });
  const rect = { ...place, ...note };

  expect(place.x).toBeGreaterThanOrEqual(274);
  expect(place.x).toBeLessThanOrEqual(286);
  expect(obstacles.every((obstacle) => !overlaps(rect, obstacle))).toBe(true);
});

test("a left-edge anchor finds an off-center gap beside full-height obstacles", () => {
  const note = defaultItemSize("note");
  const wide = { width: 1200, height: view.height };

  const obstacles = [
    { x: 0, y: 0, width: 180, height: wide.height },
    { x: 490, y: 0, width: 710, height: wide.height },
  ];

  const place = placeFreeItem(viewport, wide, note, obstacles, 24, { x: 0, y: 300 });
  const rect = { ...place, ...note };

  expect(place.x).toBeGreaterThanOrEqual(204);
  expect(place.x).toBeLessThanOrEqual(226);
  expect(obstacles.every((obstacle) => !overlaps(rect, obstacle))).toBe(true);
  expect(covers(visibleRect(viewport, wide), rect)).toBe(true);
});

test("a corner pointer finds the opening framed by obstacle edges", () => {
  const note = defaultItemSize("note");

  const obstacles = [
    { x: 0, y: 0, width: view.width, height: 240 },
    { x: 0, y: 240, width: 250, height: view.height - 240 },
    { x: 550, y: 240, width: 250, height: view.height - 240 },
  ];

  const place = placeFreeItem(viewport, view, note, obstacles, 24, { x: 0, y: 0 });
  const rect = { ...place, ...note };

  expect(obstacles.every((obstacle) => !overlaps(rect, obstacle))).toBe(true);
  expect(covers(visibleRect(viewport, view), rect)).toBe(true);
});

test("fractional obstacle edges round outward to keep the integer opening clear", () => {
  const note = defaultItemSize("note");

  const obstacles = [
    { x: 0, y: 0, width: view.width, height: 240 },
    { x: 0, y: 240, width: 250.2, height: view.height - 240 },
    { x: 549.8, y: 240, width: view.width - 549.8, height: view.height - 240 },
  ];

  const place = placeFreeItem(viewport, view, note, obstacles, 24, { x: 0, y: 0 });
  const rect = { ...place, ...note };

  expect(place.x).toBeGreaterThanOrEqual(275);
  expect(place.x).toBeLessThanOrEqual(285);
  expect(obstacles.every((obstacle) => !overlaps(rect, obstacle))).toBe(true);
  expect(covers(visibleRect(viewport, view), rect)).toBe(true);
});
