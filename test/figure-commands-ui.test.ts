import { expect, test } from "bun:test";

import { Option, Result } from "effect";

import { canvasLookup } from "../src/core/canvasLayout.ts";
import type { CutFigure } from "../src/core/cutFigure.ts";
import { applyCanvasOps, type CanvasItem, type CanvasOp } from "../src/core/planningCanvas.ts";
import { readFigures } from "../web/src/components/editor/figures/figure-clipboard.ts";
import { figureCommands } from "../web/src/components/editor/figures/figure-commands.ts";
import type { StorySelection } from "../web/src/lib/story-machine.ts";

const box = (id: string): CanvasItem => ({ kind: "rect", id, x: 30, y: 20, w: 100, h: 60, rev: 4 });

const note: CanvasItem = { kind: "note", id: "note", x: 320, y: 10, w: 120, h: 80, text: "Plan" };

const arrow: CanvasItem = {
  kind: "arrow",
  id: "arrow",
  x: 0,
  y: 0,
  rev: 3,
  start: { x: 1, y: 0, bind: { to: "left" } },
  end: { x: 2, y: 0, bind: { to: "note", exact: true } },
};

const row: CanvasItem = { kind: "row", id: "row", version: "v1", x: 0, y: 0 };

const linked = [box("left"), arrow, note, row];

const visible = { x: 0, y: 0, w: 500, h: 500 };

function board(
  items: readonly CanvasItem[],
  selected: readonly string[],
  view = visible,
  layoutLocked = false,
) {
  const writes: (readonly CanvasOp[])[] = [];
  const warnings: string[] = [];
  let choice: StorySelection | undefined;

  const commands = figureCommands({
    items,
    selection: { items: selected, target: undefined },
    plan: undefined,
    locked: true,
    layoutLocked,
    lookup: canvasLookup(items),
    visible: () => view,
    notify: (reason) => warnings.push(reason),
    select: (next) => {
      choice = next;
    },
    commitCanvas: async (ops) => {
      writes.push(ops);

      return true;
    },
    updateShot: () => {
      throw new Error("Unexpected plan edit");
    },
  });

  function result() {
    expect(writes).toHaveLength(1);

    return Result.getOrThrow(applyCanvasOps({ items }, writes[0]!, [], 10)).items;
  }

  return { commands, result, writes, warnings, choice: () => choice };
}

test("Delete leaves the row and freezes just the orphaned arrow end in the same write", () => {
  const testBoard = board(linked, ["left", "row"]);
  testBoard.commands.remove();
  const [edge, remainingNote, remainingRow] = testBoard.result();

  if (edge?.kind !== "arrow") throw new Error("The connector was lost");
  expect(edge.start.bind).toBeUndefined();
  expect(edge.x + edge.start.x).toBeCloseTo(136.25);
  expect(edge.y + edge.start.y).toBeCloseTo(50);
  expect(edge.end.bind?.to).toBe("note");
  expect(remainingNote).toEqual(note);
  expect(remainingRow).toEqual(row);
});

test("nudging an arrow moves the visible endpoint, not just the fallback behind its binding", () => {
  const testBoard = board(linked, ["arrow"]);
  testBoard.commands.nudge({ x: 0, y: 5 });
  const [, edge] = testBoard.result();

  if (edge?.kind !== "arrow") throw new Error("Missing arrow");
  expect(edge.end.bind).toEqual({ to: "note", exact: true, at: { x: 0.5, y: 45 / 80 } });
});

test("a nudge cannot overwrite a newer position from another editor", () => {
  const canvas = board([box("a")], ["a"]);
  canvas.commands.nudge({ x: 1, y: 0 });
  expect(canvas.result()[0]?.x).toBe(31);
  const newer = { items: [{ ...box("a"), x: 100, rev: 5 }] };
  expect(Result.isFailure(applyCanvasOps(newer, canvas.writes[0]!, []))).toBe(true);
});

test("Duplicate selects fresh copies offset by 10 and follows copied targets, not the originals", async () => {
  const testBoard = board(linked, ["left", "arrow", "note"]);
  await testBoard.commands.duplicate();
  const copies = testBoard.result().slice(linked.length);
  const [left, edge, right] = copies;

  if (edge?.kind !== "arrow") throw new Error("The connector was not duplicated");
  expect(left).toMatchObject({ x: 40, y: 30 });
  expect(right).toMatchObject({ x: 330, y: 20, text: "Plan" });
  expect(edge.start.bind?.to).toBe(left!.id);
  expect(edge.end.bind).toEqual({ to: right!.id, exact: true });
  expect(testBoard.choice()?.items).toEqual(copies.map(({ id }) => id));
});

test("only marked clipboard data pastes; uncopied targets freeze before crossing canvases", async () => {
  const original = board(linked, ["left", "arrow"]);
  const text = JSON.stringify(Option.getOrThrow(original.commands.copy()));
  const data = Option.getOrThrow(readFigures(text));
  expect(data.cutfac).toBe("figures/1");
  expect(readFigures(text.replace("figures/1", "other/1"))).toEqual(Option.none());
  expect(readFigures("unrelated text")).toEqual(Option.none());
  const target = board([note], []);
  await target.commands.paste(data);
  const [, left, edge] = target.result();

  if (edge?.kind !== "arrow") throw new Error("Missing pasted arrow");
  expect(left).toMatchObject({ x: 30, y: 20 });
  expect(left!.id).not.toBe("left");
  expect(edge.start.bind?.to).toBe(left!.id);
  expect(edge.end.bind).toBeUndefined();
  expect(edge.x + edge.end.x).toBe(380);
  expect(edge.y + edge.end.y).toBe(50);
});

test("an offscreen paste centers the group, not each item separately", async () => {
  const original = board(linked, ["left", "note"]);
  const target = board([], [], { ...visible, x: 1000, y: 500 });
  await target.commands.paste(Option.getOrThrow(original.commands.copy()));
  const [left, right] = target.result();
  expect((left!.x + right!.x + 120) / 2).toBe(1250);
  expect(right!.x - left!.x).toBe(290);
  expect(left!.y).toBe(720);
});

test("a locked canvas declines a valid paste so the document can handle it", () => {
  const original = board(linked, ["left"]);
  const target = board([], [], visible, true);
  expect(target.commands.paste(Option.getOrThrow(original.commands.copy()))).toBeUndefined();
  expect(target.writes).toHaveLength(0);
});

test("a duplicate that would exceed the canvas limit is not partially written or selected", async () => {
  const testBoard = board(
    Array.from({ length: 399 }, (_, i) => box(String(i))),
    ["0", "1"],
  );

  await testBoard.commands.duplicate();
  expect(testBoard.warnings).toEqual(["canvasFull"]);
  expect(testBoard.writes).toHaveLength(0);
  expect(testBoard.choice()).toBeUndefined();
});

test("z-order skips cards and preserves the order of disjoint selections in either direction", () => {
  const items = [box("a"), box("b"), row, box("c"), box("d"), box("e"), note, box("f")];

  for (const [direction, expected] of [
    ["bringForward", "adbcfe"],
    ["sendBackward", "bcaedf"],
    ["bringToFront", "adfbce"],
    ["sendToBack", "bceadf"],
  ] as const) {
    const testBoard = board(items, ["b", "c", "e"]);
    testBoard.commands.order(direction);
    const next = testBoard.result();
    expect(next.flatMap((item) => (item.kind === "rect" ? [item.id] : [])).join("")).toBe(expected);
    expect(next).toContainEqual(row);
    expect(next).toContainEqual(note);
  }
});

test("a mixed style change is one revision-guarded write and never overwrites the note", () => {
  const testBoard = board(linked, ["note", "arrow", "left"]);
  testBoard.commands.style({ color: "red", fill: "solid" });
  const [rect, edge, originalNote] = testBoard.result();
  expect(rect).toMatchObject({ color: "red", fill: "solid" });
  expect(edge).toMatchObject({ color: "red" });
  expect(edge).not.toHaveProperty("fill");
  expect(originalNote).toEqual(note);
  const changed = linked.with(1, { ...arrow, rev: 9 });
  expect(Result.isFailure(applyCanvasOps({ items: changed }, testBoard.writes[0]!, []))).toBe(true);
});

test("reselecting the current style makes no board or cut write, including implicit defaults", () => {
  const defaults = { color: "ink", size: "m", fill: "none" } as const;
  const canvas = board(linked, ["left", "arrow"]);
  canvas.commands.style(defaults);
  expect(canvas.writes).toHaveLength(0);

  const cut = inside(
    [{ kind: "rect", id: "a", x: 0.1, y: 0.3, w: 0.5, h: 0.4, color: "blue" }],
    ["a"],
  );

  cut.commands.style({ color: "blue", size: "m", fill: "none" });
  expect(cut.writes).toHaveLength(0);
});

test("resetting style removes default keys and skips unchanged figures in the same selection", () => {
  const painted: CanvasItem = {
    kind: "rect",
    id: "b",
    x: 1,
    y: 2,
    w: 30,
    h: 40,
    color: "red",
    size: "xl",
    fill: "solid",
  };

  const canvas = board([box("a"), painted], ["a", "b"]);
  canvas.commands.style({ color: "ink", size: "m", fill: "none" });
  const [unchanged, reset] = canvas.result();
  expect(unchanged).toEqual(box("a"));
  expect(reset).toEqual({ kind: "rect", id: "b", x: 1, y: 2, w: 30, h: 40, rev: 10 });
  expect(canvas.writes[0]).toHaveLength(1);
});

function inside(figures: readonly CutFigure[], pick?: readonly [string, ...string[]]) {
  const shot = {
    id: "cut",
    seconds: 1,
    line: "",
    visual: "scene",
    sketch: "",
    purpose: "",
    figures,
  };

  const writes: (readonly CutFigure[])[] = [];
  let choice: StorySelection | undefined;

  const commands = figureCommands({
    items: [],
    selection: { items: [], target: { selected: [1], ...(pick && { figures: pick }) } },
    plan: { title: "Plan", why: "Story", shots: [shot] },
    locked: false,
    layoutLocked: false,
    lookup: canvasLookup([]),
    visible: () => visible,
    select: (next) => {
      choice = next;
    },
    notify: (reason) => {
      throw new Error(reason);
    },
    commitCanvas: async () => {
      throw new Error("Unexpected canvas edit");
    },
    updateShot: (id, update) => {
      if (shot.id !== id) return false;
      writes.push(update(figures));

      return true;
    },
  });

  return { commands, writes, choice: () => choice };
}

test("pasting into a selected cut preserves fractions, rebinds arrows and selects the new figures", async () => {
  const items: readonly CutFigure[] = [
    { kind: "ellipse", id: "circle", x: 0.24, y: 0.25, w: 0.5, h: 0.5 },
    { kind: "arrow", id: "arrow", start: { x: 0, y: 0.5 }, end: { x: 0.24, y: 0.5, to: "circle" } },
  ];

  const source = inside(items, ["circle", "arrow"]);
  const target = inside([]);
  const encoded = JSON.stringify(Option.getOrThrow(source.commands.copy()));
  await target.commands.paste(Option.getOrThrow(readFigures(encoded)));
  expect(target.writes).toHaveLength(1);
  const [ellipse, edge] = target.writes[0]!;
  expect(ellipse).toMatchObject({ x: 0.24, y: 0.25, w: 0.5, h: 0.5 });
  expect(ellipse!.id).not.toBe("circle");
  expect(edge).toMatchObject({ end: { to: ellipse!.id } });
  expect(target.choice()?.target?.figures).toEqual([ellipse!.id, edge!.id]);
  expect(target.choice()?.target?.styleFrames).toBeUndefined();
});

test("canvas ↔ cut paste uses the 240-unit frame and keeps the figure editable in both spaces", async () => {
  const target = inside([]);
  await target.commands.paste(Option.getOrThrow(board(linked, ["left"]).commands.copy()));
  const rect = target.writes[0]![0]!;

  if (rect.kind !== "rect") throw new Error("Missing pasted rectangle");
  expect(rect.w).toBeCloseTo(100 / 240);
  const source = inside([rect], [rect.id]);
  expect(Option.getOrThrow(source.commands.editing).space).toEqual({ kind: "cut", shotId: "cut" });
  const canvas = board([], []);
  await canvas.commands.paste(Option.getOrThrow(source.commands.copy()));
  const [copy] = canvas.result();
  expect(copy).toMatchObject({ x: 200, y: 220, w: 100, h: 60 });
  expect(Option.getOrThrow(board([copy!], [copy!.id]).commands.editing).space).toEqual({
    kind: "canvas",
  });
});
