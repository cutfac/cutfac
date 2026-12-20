import { expect, test } from "bun:test";

import type { CanvasRequest } from "../src/core/canvasChange.ts";
import { canvasLayout, canvasSelection, type LayoutItem } from "../src/core/canvasLayout.ts";
import type { Planning } from "../src/core/planning.ts";

const shot1 = {
  id: "s1",
  sketch: "open",
  visual: "Platform",
  line: "Go",
  purpose: "Opening",
  seconds: 2,
};

const shot2 = {
  id: "s2",
  sketch: "steps",
  visual: "Steps",
  line: "Stay",
  purpose: "Middle",
  seconds: 4,
};

function canvasBook(first = shot1): Planning {
  return {
    version: 1,
    revision: 5,
    created: "2026-01-01T00:00:00.000Z",
    current: "v1",
    versions: [
      {
        id: "v1",
        feedbackId: "f1",
        index: 0,
        at: "2026-01-01T00:00:00.000Z",
        value: { kind: "board", plan: { title: "Return", why: "Waiting", shots: [first, shot2] } },
      },
    ],
    drafts: [],
    canvas: {
      items: [
        { id: "main", kind: "row", x: 100, y: 50, version: "v1" },
        { id: "wide", kind: "note", x: 10, y: 20, w: 320, h: 200, text: "Wide" },
        { id: "plain", kind: "note", x: 0, y: 0, text: "Plain" },
        { id: "ref", kind: "reference", x: 500, y: 600, path: "references/logo.png" },
        { id: "loose", kind: "cut", x: 700, y: 800, shot: first },
      ],
    },
  };
}

test("a saved dangling cut binding exposes only its fallback point, not a nonexistent target", () => {
  const book = canvasBook();

  const arrow = {
    id: "old",
    kind: "arrow",
    x: 0,
    y: 60,
    start: { x: 0, y: 0 },
    end: { x: 160, y: 0, bind: { to: { row: "main", cut: "gone" } } },
  } as const;

  const layout = canvasLayout({ ...book, canvas: { items: [...book.canvas!.items, arrow] } });
  const visible = layout.items.find((item) => item.kind === "arrow");

  expect(visible?.kind === "arrow" && visible.end).toEqual({ x: 160, y: 60 });
});

test("the agent layout only includes figure style overrides", () => {
  const plain = { id: "a", kind: "rect", x: 0, y: 0, w: 80, h: 50 } as const;

  const { items } = canvasLayout({
    ...canvasBook(),
    canvas: {
      items: [
        { ...plain, color: "ink", size: "m", fill: "none" },
        { ...plain, id: "b", color: "blue", size: "s", fill: "solid" },
      ],
    },
  });

  expect(items[0]).toEqual(plain);
  expect(items[1]).toMatchObject({ color: "blue", size: "s", fill: "solid" });
});

test("canvasLayout reports lineNeeds only for overlong lines in rows and loose cuts", () => {
  const { items } = canvasLayout(canvasBook({ ...shot1, line: "가나다라마바".repeat(4) }));
  const row = items.find((item) => item.kind === "row");
  const loose = items.find((item) => item.kind === "cut");

  expect(row?.cuts[0]).toHaveProperty("lineNeeds", 4);
  expect(row?.cuts[1]).not.toHaveProperty("lineNeeds");
  expect(loose?.shot).toHaveProperty("lineNeeds", 4);
});

test("canvasLayout gives rows their real width and absolute cut boxes and notes their own size", () => {
  const layout = canvasLayout(canvasBook());

  expect(layout.units).toContain("24 units");

  const row = layout.items.find(
    (item): item is Extract<LayoutItem, { kind: "row" }> => item.kind === "row",
  )!;

  expect(row).toMatchObject({
    id: "main",
    x: 100,
    y: 50,
    w: 600,
    h: 392,
    current: true,
    title: "Return",
  });
  expect(row.cuts).toEqual([
    {
      number: 1,
      id: "s1",
      x: 116,
      y: 114,
      w: 266,
      h: 312,
      visual: "Platform",
      line: "Go",
      purpose: "Opening",
      seconds: 2,
    },
    {
      number: 2,
      id: "s2",
      x: 418,
      y: 114,
      w: 266,
      h: 312,
      visual: "Steps",
      line: "Stay",
      purpose: "Middle",
      seconds: 4,
    },
  ]);

  expect(layout.items.find((item) => item.id === "wide")).toMatchObject({ w: 320, h: 200 });
  expect(layout.items.find((item) => item.id === "plain")).toMatchObject({ w: 240, h: 176 });
  expect(layout.items.find((item) => item.id === "ref")).toMatchObject({
    w: 220,
    h: 176,
    path: "references/logo.png",
  });
  expect(layout.items.find((item) => item.id === "loose")).toMatchObject({
    w: 266,
    h: 312,
    shot: {
      id: "s1",
      visual: "Platform",
      line: "Go",
      purpose: "Opening",
      seconds: 2,
    },
  });
  expect(layout.bounds).toEqual({ x: 0, y: 0, w: 966, h: 1112 });
});

test("a row uses its pending board draft and a book without a saved canvas still shows its main row", () => {
  const book: Planning = {
    version: 1,
    created: "2026-01-01T00:00:00.000Z",
    current: "v1",
    versions: [
      {
        id: "v1",
        feedbackId: "f1",
        index: 0,
        at: "2026-01-01T00:00:00.000Z",
        value: { kind: "board", plan: { title: "Saved", why: "Waiting", shots: [shot1] } },
      },
    ],
    drafts: [
      {
        base: "v1",
        token: "draft-token",
        value: {
          kind: "board",
          plan: { title: "Draft", why: "Waiting", shots: [shot1, shot2] },
        },
      },
    ],
  };

  const layout = canvasLayout(book);
  const row = layout.items[0];

  expect(row).toMatchObject({
    id: "main",
    kind: "row",
    version: "v1",
    current: true,
    title: "Draft",
    w: 600,
    h: 392,
  });
  expect(row?.kind === "row" && row.cuts).toHaveLength(2);

  const empty: Planning = {
    version: 1,
    created: "2026-01-01T00:00:00.000Z",
    versions: [],
    drafts: [],
  };

  const emptyLayout = canvasLayout(empty);

  expect(emptyLayout.units).toContain("24 units");
  expect(emptyLayout.bounds).toBeNull();
  expect(emptyLayout.items).toEqual([]);
});

test("canvasSelection keeps request order, reports missing and changed items, and marks whole selections", () => {
  const book: Planning = {
    version: 1,
    created: "2026-01-01T00:00:00.000Z",
    versions: [],
    drafts: [],
    canvas: {
      items: [
        { id: "a", kind: "note", x: 0, y: 0, text: "A", rev: 1 },
        { id: "b", kind: "note", x: 10, y: 10, text: "B", rev: 5 },
        { id: "ref", kind: "reference", x: 20, y: 20, path: "references/a.png", rev: 4 },
      ],
    },
  };

  const request: CanvasRequest = { selected: ["missing", "b", "a"], revision: 3 };
  const view = canvasSelection(book, request);

  expect(view.revision).toBe(3);
  expect(view.whole).toBe(false);
  expect(view.selected.map((item) => item.id)).toEqual(["b", "a"]);
  expect(view.missing).toEqual(["missing"]);
  expect(view.changedSinceRequest).toEqual(["b"]);

  const whole = canvasSelection(book, { selected: [], revision: 3 });

  expect(whole.revision).toBe(3);
  expect(whole.whole).toBe(true);
  expect(whole.selected).toEqual([]);
  expect(whole.missing).toEqual([]);
  expect(whole.changedSinceRequest).toEqual(["b", "ref"]);
});
