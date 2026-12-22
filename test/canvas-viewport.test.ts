import { expect, test } from "bun:test";

import { rowSize } from "../src/core/canvasLayout.ts";
import { canvasBounds } from "../web/src/components/editor/canvas-board.ts";
import { figureBoxes } from "../web/src/components/editor/figures/figure-targets.ts";
import {
  BOTTOM_TOOLBAR_CLEARANCE,
  canvasOpening,
  decodeViewports,
  frameRow,
  frameRows,
  frameRowsWithCompanion,
  INITIAL_FIT_MIN_ZOOM,
  viewportIn,
  viewportsKey,
  withViewport,
  type CanvasViewport,
  type ViewportScope,
} from "../web/src/lib/canvas-viewport.ts";
import { installFakeWindow } from "./canvasWindowDom.ts";

const pane = { width: 1450, height: 780 };

installFakeWindow();

// story-shot.tsx hides cut descriptions below 0.65 zoom.
const DESCRIPTION_ZOOM = 0.65;

test("fit includes figures beyond the cards without adding a phantom origin on a figures-only board", () => {
  const figures = figureBoxes(
    [{ kind: "rect", id: "remote", x: -1900, y: 600, w: 100, h: 80 }],
    [],
  );

  expect(canvasBounds(figures, { x: 0, y: 0, width: 0, height: 0 })).toEqual({
    x: -1900,
    y: 600,
    width: 100,
    height: 80,
  });
  expect(canvasBounds(figures, { x: 100, y: -100, width: 300, height: 200 })).toEqual({
    x: -1900,
    y: -100,
    width: 2300,
    height: 780,
  });
});

test("a 7-cut row opens with cut descriptions showing and its left edge in view", () => {
  const row = { x: 0, y: 80, ...rowSize(7) };
  const viewport = frameRow(row, pane);

  expect(viewport.zoom).toBeGreaterThanOrEqual(DESCRIPTION_ZOOM);
  expect(viewport.x + row.x * viewport.zoom).toBeGreaterThanOrEqual(0);
  expect(viewport.x + row.x * viewport.zoom).toBeLessThan(pane.width);
  expect(viewport.y + row.y * viewport.zoom).toBeGreaterThanOrEqual(0);
});

test("a row wider than the pane keeps its readable zoom and its left edge in view", () => {
  const row = { x: 60, y: 80, ...rowSize(9) };
  const viewport = frameRow(row, pane);
  const left = viewport.x + row.x * viewport.zoom;

  expect(viewport.zoom).toBeCloseTo(0.66);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left).toBeLessThan(pane.width / 4);
});

test("a narrow row fits fully without zooming past 1.1", () => {
  const row = { x: 40, y: 20, ...rowSize(2) };
  const viewport = frameRow(row, pane);
  const left = viewport.x + row.x * viewport.zoom;
  const top = viewport.y + row.y * viewport.zoom;

  expect(viewport.zoom).toBeCloseTo(1.1);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(pane.width);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(pane.height);
});

test("a row taller than the pane keeps its header in view", () => {
  const row = { x: 0, y: 100, ...rowSize(7) };
  const viewport = frameRow(row, { width: 1450, height: 240 });
  const top = viewport.y + row.y * viewport.zoom;

  expect(viewport.zoom).toBeCloseTo(0.66);
  expect(top).toBeCloseTo(24, 1);
});

test("a 7-cut row opens fully in view on a realistic pane", () => {
  const view = { width: 1080, height: 720 };
  const row = { x: 0, y: 80, ...rowSize(7) };
  const viewport = frameRow(row, view, INITIAL_FIT_MIN_ZOOM);
  const left = viewport.x + row.x * viewport.zoom;

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width);
});

test("a 14-cut row clamps at the initial fit floor and keeps its left edge in view", () => {
  const view = { width: 1080, height: 720 };
  const row = { x: 60, y: 80, ...rowSize(14) };
  const viewport = frameRow(row, view, INITIAL_FIT_MIN_ZOOM);
  const left = viewport.x + row.x * viewport.zoom;

  expect(viewport.zoom).toBeCloseTo(INITIAL_FIT_MIN_ZOOM);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left).toBeLessThan(view.width / 4);
});

test("a 9-cut row and a 10-cut row fit completely in a half-screen pane at the initial floor", () => {
  const view = { width: 960, height: 780 };

  for (const count of [9, 10]) {
    const row = { x: 60, y: 80, ...rowSize(count) };
    const viewport = frameRow(row, view, INITIAL_FIT_MIN_ZOOM);
    const left = viewport.x + row.x * viewport.zoom;
    const top = viewport.y + row.y * viewport.zoom;

    expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width + 0.5);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(view.height);
  }
});

test("a 14-cut row still clamps at the initial floor in a half-screen pane with its left edge in view", () => {
  const view = { width: 960, height: 780 };
  const row = { x: 60, y: 80, ...rowSize(14) };
  const viewport = frameRow(row, view, INITIAL_FIT_MIN_ZOOM);
  const left = viewport.x + row.x * viewport.zoom;

  expect(viewport.zoom).toBeCloseTo(INITIAL_FIT_MIN_ZOOM);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left).toBeLessThan(view.width / 4);
  expect(left + row.width * viewport.zoom).toBeGreaterThan(view.width);
});

test("framing an existing row together with a new row keeps both fully in view", () => {
  const view = { width: 1080, height: 720 };
  const existing = { x: 0, y: 80, ...rowSize(7) };
  const added = { x: 0, y: existing.y + existing.height + 64, ...rowSize(7) };
  const viewport = frameRows([existing, added], view, INITIAL_FIT_MIN_ZOOM);

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);

  for (const row of [existing, added]) {
    const left = viewport.x + row.x * viewport.zoom;
    const top = viewport.y + row.y * viewport.zoom;

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(view.height);
  }
});

test("a derived row directly below its source frames both rows inside the pane", () => {
  const view = { width: 1080, height: 720 };
  const source = { x: 0, y: 80, ...rowSize(7) };
  const derived = { x: 0, y: source.y + source.height + 64, ...rowSize(7) };
  const viewport = frameRowsWithCompanion([source], [derived], view, INITIAL_FIT_MIN_ZOOM);

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);

  for (const row of [source, derived]) {
    const left = viewport.x + row.x * viewport.zoom;
    const top = viewport.y + row.y * viewport.zoom;

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(view.height);
  }
});

test("two stacked 9-cut rows fit completely in a half-screen pane", () => {
  const view = { width: 960, height: 780 };
  const source = { x: 60, y: 80, ...rowSize(9) };
  const derived = { x: 60, y: source.y + source.height + 64, ...rowSize(9) };
  const viewport = frameRowsWithCompanion([source], [derived], view, INITIAL_FIT_MIN_ZOOM);

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);

  for (const row of [source, derived]) {
    const left = viewport.x + row.x * viewport.zoom;
    const top = viewport.y + row.y * viewport.zoom;

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width + 0.5);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(view.height);
  }
});

test("two four-cut rows keep their bottom above the bottom toolbar clearance", () => {
  const view = { width: 1080, height: 720 };
  const first = { x: 0, y: 80, ...rowSize(4) };
  const second = { x: 0, y: first.y + first.height + 64, ...rowSize(4) };
  const viewport = frameRows([first, second], view, INITIAL_FIT_MIN_ZOOM);
  const top = viewport.y + first.y * viewport.zoom;
  const bottom = viewport.y + (second.y + second.height) * viewport.zoom;

  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeLessThanOrEqual(view.height - BOTTOM_TOOLBAR_CLEARANCE + 0.5);
  expect(viewport.x + first.x * viewport.zoom).toBeGreaterThanOrEqual(0);
  expect(viewport.x + (first.x + first.width) * viewport.zoom).toBeLessThanOrEqual(view.width);
});

test("an overview with no entry row keeps its bounds above the bottom toolbar clearance", async () => {
  const { openingOverview } = await import("../web/src/components/editor/canvas-flow.tsx");
  const view = { width: 1080, height: 720 };
  const bounds = { x: 0, y: 0, width: 600, height: 1000 };
  const viewport = openingOverview(bounds, view.width, view.height);
  const top = viewport.y + bounds.y * viewport.zoom;
  const bottom = viewport.y + (bounds.y + bounds.height) * viewport.zoom;

  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeLessThanOrEqual(view.height - BOTTOM_TOOLBAR_CLEARANCE + 0.5);
});

test("a widely separated companion never pulls the newly added row offscreen", () => {
  const view = { width: 1080, height: 720 };
  const active = { x: 0, y: 80, ...rowSize(7) };
  const added = { x: 4200, y: 80, ...rowSize(7) };
  const viewport = frameRowsWithCompanion([active], [added], view, INITIAL_FIT_MIN_ZOOM);
  const left = viewport.x + added.x * viewport.zoom;
  const top = viewport.y + added.y * viewport.zoom;

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left).toBeLessThan(view.width / 4);
  expect(left + Math.min(added.width, 266) * viewport.zoom).toBeLessThanOrEqual(view.width);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top + added.height * viewport.zoom).toBeLessThanOrEqual(view.height);
});

test("stacked rows that overflow the zoom floor still reveal the newest added rows", () => {
  const view = { width: 1080, height: 720 };
  const active = { x: 0, y: 0, ...rowSize(7) };
  const added = [456, 912, 1368, 1824, 2280].map((y) => ({ x: 0, y, ...rowSize(7) }));
  const combined = frameRows([active, ...added], view, INITIAL_FIT_MIN_ZOOM);
  const last = added.at(-1)!;

  expect(combined.zoom).toBeCloseTo(INITIAL_FIT_MIN_ZOOM);
  expect(combined.y + (last.y + last.height) * combined.zoom).toBeGreaterThan(view.height);

  const viewport = frameRowsWithCompanion([active], added, view, INITIAL_FIT_MIN_ZOOM);

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);

  for (const row of added) {
    const left = viewport.x + row.x * viewport.zoom;
    const top = viewport.y + row.y * viewport.zoom;

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(view.height);
  }

  const overflowing = [456, 912, 1368, 1824, 2280, 2736].map((y) => ({
    x: 0,
    y,
    ...rowSize(7),
  }));

  const suffix = frameRowsWithCompanion([active], overflowing, view, INITIAL_FIT_MIN_ZOOM);
  const oldest = overflowing[0]!;

  expect(suffix.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);
  expect(suffix.y + oldest.y * suffix.zoom).toBeLessThan(0);

  for (const row of overflowing.slice(-5)) {
    const left = suffix.x + row.x * suffix.zoom;
    const top = suffix.y + row.y * suffix.zoom;

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * suffix.zoom).toBeLessThanOrEqual(view.width);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * suffix.zoom).toBeLessThanOrEqual(view.height);
  }
});

test("new rows alone zoom out to fit even without a companion row", () => {
  const view = { width: 1080, height: 720 };
  const added = [0, 440, 880].map((y) => ({ x: 0, y, ...rowSize(7) }));
  const viewport = frameRowsWithCompanion([], added, view, INITIAL_FIT_MIN_ZOOM, 1);

  expect(viewport.zoom).toBeLessThan(1);
  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);

  for (const row of added) {
    const left = viewport.x + row.x * viewport.zoom;
    const top = viewport.y + row.y * viewport.zoom;

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + row.width * viewport.zoom).toBeLessThanOrEqual(view.width);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + row.height * viewport.zoom).toBeLessThanOrEqual(view.height);
  }
});

test("widely separated targets keep the newest added row onscreen", () => {
  const view = { width: 1080, height: 720 };
  const older = { x: 0, y: 80, ...rowSize(7) };
  const newest = { x: 4200, y: 80, ...rowSize(7) };
  const viewport = frameRowsWithCompanion([], [older, newest], view, INITIAL_FIT_MIN_ZOOM);
  const left = viewport.x + newest.x * viewport.zoom;
  const top = viewport.y + newest.y * viewport.zoom;

  expect(viewport.zoom).toBeGreaterThanOrEqual(INITIAL_FIT_MIN_ZOOM);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left).toBeLessThan(view.width / 4);
  expect(left + Math.min(newest.width, 266) * viewport.zoom).toBeLessThanOrEqual(view.width);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top + newest.height * viewport.zoom).toBeLessThanOrEqual(view.height);
});

test("a focused row carries an optional companion row and clears both", async () => {
  const { clearFocusedRow, focusedCompanion, focusedRow, focusRowOnOpen, forgetFocusedRow } =
    await import("../web/src/components/editor/story-viewport.ts");

  focusRowOnOpen("item-companion", "row:new", "row:source");
  expect(focusedRow("item-companion")).toBe("row:new");
  expect(focusedCompanion("item-companion")).toBe("row:source");

  clearFocusedRow("item-companion", "row:other");
  expect(focusedRow("item-companion")).toBe("row:new");
  expect(focusedCompanion("item-companion")).toBe("row:source");

  clearFocusedRow("item-companion", "row:new");
  expect(focusedRow("item-companion")).toBeUndefined();
  expect(focusedCompanion("item-companion")).toBeUndefined();

  focusRowOnOpen("item-forgotten", "row:new", "row:source");
  forgetFocusedRow("item-forgotten");
  expect(focusedRow("item-forgotten")).toBeUndefined();
  expect(focusedCompanion("item-forgotten")).toBeUndefined();
});

test("a history row takes priority over the focused row and remembered viewport", () => {
  const opening = canvasOpening({
    historyRow: "row:temp",
    remembered: { x: 12, y: -30, zoom: 0.3 },
    focused: "row:film",
    entry: undefined,
  });

  expect(opening).toEqual({ kind: "row", node: "row:temp" });
});

test("reopening keeps the remembered viewport instead of framing the entry row", () => {
  const remembered = { x: 12, y: -30, zoom: 0.92 };
  const entry = "row:main";

  expect(canvasOpening({ remembered, focused: undefined, entry })).toEqual({
    kind: "remembered",
    viewport: remembered,
  });
  expect(canvasOpening({ remembered: undefined, focused: undefined, entry })).toEqual({
    kind: "row",
    node: entry,
  });
  expect(canvasOpening({ remembered, focused: "row:film", entry })).toEqual({
    kind: "row",
    node: "row:film",
  });
  expect(canvasOpening({ remembered: undefined, focused: undefined, entry: undefined })).toEqual({
    kind: "fit",
  });
});

const scope = (
  root: string,
  itemId = "intro",
  created: string | undefined = "2026-01-01",
): ViewportScope => ({ root, itemId, created });

const at = (zoom: number): CanvasViewport => ({ x: 12, y: -30, zoom });

test("a stored viewport round-trips through the workspace record", () => {
  const intro = scope("/ws/a");
  const json = withViewport(null, intro, at(0.92));

  expect(Object.values(decodeViewports(json))).toEqual([at(0.92)]);
  expect(viewportIn(json, intro)).toEqual(at(0.92));
});

test("corrupt JSON and a zoom of zero or less decode to nothing", () => {
  const intro = scope("/ws/a");

  expect(decodeViewports("{not json")).toEqual({});
  expect(viewportIn("{not json", intro)).toBeUndefined();
  expect(viewportIn(withViewport(null, intro, { x: 0, y: 0, zoom: 0 }), intro)).toBeUndefined();
  expect(viewportIn(withViewport(null, intro, { x: 0, y: 0, zoom: -1 }), intro)).toBeUndefined();
});

test("items keep their own remembered viewport in one workspace", () => {
  const intro = scope("/ws/a", "intro", "c1");
  const outro = scope("/ws/a", "outro", "c2");
  const json = withViewport(withViewport(null, intro, at(0.92)), outro, at(1.4));

  expect(viewportIn(json, intro)).toEqual(at(0.92));
  expect(viewportIn(json, outro)).toEqual(at(1.4));
});

test("the same item id in two workspaces keeps its own viewport", () => {
  const session = new Map<string, string>();

  const remember = (item: ViewportScope, viewport: CanvasViewport) => {
    const key = viewportsKey(item.root);
    session.set(key, withViewport(session.get(key) ?? null, item, viewport));
  };

  const recall = (item: ViewportScope) =>
    viewportIn(session.get(viewportsKey(item.root)) ?? null, item);

  const first = scope("/ws/a", "intro", "c1");
  const second = scope("/ws/b", "intro", "c1");
  remember(first, at(0.92));
  remember(second, at(1.4));

  expect(recall(first)).toEqual(at(0.92));
  expect(recall(second)).toEqual(at(1.4));
});

test("a recreated item with the same id starts without the old viewport", () => {
  const old = scope("/ws/a", "intro", "c1");
  const recreated = scope("/ws/a", "intro", "c2");
  const json = withViewport(null, old, at(0.92));

  expect(viewportIn(json, recreated)).toBeUndefined();
});
