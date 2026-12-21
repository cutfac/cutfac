import { afterEach, expect, test } from "bun:test";

import "./renderEnglish.ts";
import type { CanvasFigure } from "../src/core/canvasFigure.ts";
import type { CutFigure } from "../src/core/cutFigure.ts";
import { canvasFigureToGeom, cutFigureToGeom } from "../src/core/figureAdapt.ts";
import { boxBindBox, resolveConnector } from "../src/core/figureGeometry.ts";
import {
  DEFAULT_FIGURE_STYLE as style,
  type BindBox,
  type FigureGeom,
} from "../src/core/figureModel.ts";
import type { CanvasItem, CanvasOp } from "../src/core/planningCanvas.ts";
import { applyOutcome } from "../web/src/components/editor/figures/figure-apply.ts";
import type {
  FigureGestureContext,
  FigureSpaceKey,
} from "../web/src/components/editor/figures/figure-contract.ts";
import { figureEngine, overlay } from "../web/src/components/editor/figures/figure-engine.ts";
import { figureBoxes, lookupOf } from "../web/src/components/editor/figures/figure-resolve.ts";
import type { GestureSpace } from "../web/src/components/editor/figures/figure-session.ts";
import { commitText } from "../web/src/components/editor/figures/figure-text-commit.ts";
import { figureMeasure } from "../web/src/components/editor/figures/figure-text.ts";
import { figureTools } from "../web/src/components/editor/figures/figure-tools.ts";
import { en } from "../web/src/i18n/en.tsx";

type CutUpdate = (figures: readonly CutFigure[]) => readonly CutFigure[];

const frame = { width: 240, height: 120 };

const canvas: FigureSpaceKey = { kind: "canvas" };

const cut: FigureSpaceKey = { kind: "cut", shotId: "s" };

const frames = { requestAnimationFrame: () => 0 };

function board(
  canvasFigures: readonly CanvasFigure[],
  commit: () => Promise<boolean> = () => Promise.resolve(true),
) {
  const writes: (readonly CanvasOp[])[] = [];
  const updates: CutUpdate[] = [];
  const selections: (readonly string[])[] = [];
  const notices: string[] = [];

  const ctx: FigureGestureContext = {
    canvasFigures,
    canvasItems: canvasFigures,
    targets: [],
    selected: [],
    cutSelected: undefined,
    layoutLocked: false,
    cutAt: () => ({ kind: "outside" }),
    commitCanvas: (ops) => {
      writes.push(ops);

      return commit();
    },
    updateShot: (_shotId, update) => {
      updates.push(update);

      return true;
    },
    select: (ids) => {
      selections.push(ids);
    },
    notify: (message) => {
      notices.push(message);
    },
  };

  figureEngine.setContext(ctx);

  return { ctx, writes, updates, selections, notices };
}

function later() {
  const resolvers: ((saved: boolean) => void)[] = [];
  const promise = new Promise<boolean>((resolve) => resolvers.push(resolve));

  return {
    commit: () => promise,
    settle: (saved: boolean) => {
      for (const resolve of resolvers) resolve(saved);
    },
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  figureEngine.setContext(undefined);
  figureTools.reset();
  figureTools.set({ locked: false });
});

const words: CanvasFigure = { id: "words", kind: "text", x: 300, y: 0, text: "Hello", rev: 4 };

const pointer: CanvasFigure = {
  id: "pointer",
  kind: "arrow",
  x: 0,
  y: 0,
  rev: 2,
  start: { x: 0, y: 10 },
  end: { x: 295, y: 10, bind: { to: "words" } },
};

const edit = (geom: FigureGeom, space: FigureSpaceKey = canvas) => ({
  space,
  geom,
  draft: false,
  lookup: lookupOf([]),
  frame: space.kind === "cut" ? frame : undefined,
});

test("a canvas text left blank is removed with its revision, freeing arrows bound to it", () => {
  const { writes } = board([words, pointer]);
  const geom = canvasFigureToGeom(words);
  const lookup = geom.kind === "text" ? lookupOf([boxBindBox(geom)]) : lookupOf([]);

  commitText({ ...edit(geom), lookup }, "  ", { text: "Hello", rev: 4 });

  const [ops] = writes;
  const freed = ops?.find((op) => op.op === "put");

  expect(ops?.at(-1)).toEqual({ op: "remove", id: "words", expected: { rev: 4 } });
  expect(freed?.op === "put" && freed.expected).toEqual({ rev: 2 });
  expect(freed?.op === "put" && freed.item.kind === "arrow" && freed.item.end.bind).toBe(undefined);
});

test("the blank line Enter leaves after a Korean syllable is not saved, leading spaces are", () => {
  const box: CanvasFigure = {
    id: "box",
    kind: "rect",
    x: 0,
    y: 0,
    w: 80,
    h: 40,
    text: "구도",
    rev: 2,
  };

  const { writes } = board([words, box]);

  commitText(edit(canvasFigureToGeom(box)), "구도\n", { text: "구도", rev: 2 });
  commitText(edit(canvasFigureToGeom(words)), "  Hello there \n", { text: "Hello", rev: 4 });

  expect(writes).toHaveLength(1);
  expect(writes[0]?.[0]).toMatchObject({ op: "put", item: { id: "words", text: "  Hello there" } });
});

test("an edited text is written against the revision it had when editing began", () => {
  const { writes } = board([{ ...words, rev: 6 }]);

  commitText(edit(canvasFigureToGeom(words)), "Hello there", { text: "Hello", rev: 4 });

  expect(writes).toHaveLength(1);

  expect(writes[0]?.[0]).toMatchObject({
    op: "put",
    item: { id: "words", text: "Hello there" },
    expected: { rev: 4 },
  });
});

test("a figure removed while its text was edited is not written back", () => {
  const { writes, updates, notices } = board([]);

  commitText(edit(canvasFigureToGeom(words)), "Changed", { text: "Hello", rev: 4 });

  expect(writes).toEqual([]);
  expect(notices).toEqual([en.canvasFigures.textChanged]);

  const text: CutFigure = { id: "t", kind: "text", x: 0.5, y: 0.5, text: "Look" };
  const other: CutFigure = { id: "o", kind: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2 };

  commitText(edit(cutFigureToGeom(text, frame), cut), "Changed", { text: "Look", rev: undefined });

  expect(updates[0]?.([other])).toEqual([other]);
});

test("a cut text changed elsewhere while it was edited keeps that change and says so", () => {
  const { ctx, notices } = board([]);
  const text: CutFigure = { id: "t", kind: "text", x: 0.5, y: 0.5, text: "Look" };
  const theirs = { ...text, text: "Theirs" };
  const after: (readonly CutFigure[])[] = [];

  figureEngine.setContext({
    ...ctx,
    updateShot: (_shotId, update) => {
      after.push(update([theirs]));

      return true;
    },
  });

  commitText(edit(cutFigureToGeom(text, frame), cut), "Mine", { text: "Look", rev: undefined });

  expect(after).toEqual([[theirs]]);
  expect(notices).toEqual([en.canvasFigures.textChanged]);
});

test("an empty standalone text is removed even when the editor closes unchanged", () => {
  const blank: CanvasFigure = { id: "blank", kind: "text", x: 0, y: 0, text: " ", rev: 3 };
  const { writes } = board([blank, words]);

  commitText(edit(canvasFigureToGeom(words)), "Hello", { text: "Hello", rev: 4 });
  commitText(edit(canvasFigureToGeom(blank)), " ", { text: " ", rev: 3 });

  expect(writes).toEqual([[{ op: "remove", id: "blank", expected: { rev: 3 } }]]);
});

test("a new text is selected once its write is saved, never on refusal or with the tool lock", async () => {
  const draft = { ...edit(canvasFigureToGeom({ ...words, text: "" })), draft: true };
  const origin = { text: "", rev: undefined };
  const saving = later();
  const { selections } = board([], saving.commit);

  commitText(draft, "New", origin);

  expect(selections).toEqual([]);
  saving.settle(true);
  await settled();

  expect(selections).toEqual([["words"]]);

  const refused = board([], () => Promise.resolve(false));
  commitText(draft, "New", origin);
  await settled();

  expect(refused.selections).toEqual([]);

  const locked = board([]);
  figureTools.set({ locked: true });
  commitText(draft, "New", origin);
  await settled();

  expect(locked.selections).toEqual([]);
});

test("emptying a rectangle's label keeps the rectangle and drops the label", () => {
  const box: CanvasFigure = {
    id: "box",
    kind: "rect",
    x: 0,
    y: 0,
    w: 100,
    h: 60,
    text: "Hi",
    rev: 7,
  };

  const { writes } = board([box]);

  commitText(edit(canvasFigureToGeom(box)), "", { text: "Hi", rev: 7 });

  expect(writes).toEqual([
    [
      {
        op: "put",
        item: { id: "box", kind: "rect", x: 0, y: 0, w: 100, h: 60 },
        expected: { rev: 7 },
      },
    ],
  ]);
});

test("a new text the user leaves empty is never written", () => {
  const { writes, updates } = board([]);
  const geom = canvasFigureToGeom({ id: "draft", kind: "text", x: 0, y: 0, text: "" });
  const origin = { text: "", rev: undefined };

  commitText({ ...edit(geom), draft: true }, "", origin);
  commitText({ ...edit(geom, cut), draft: true }, "", origin);

  expect(writes).toEqual([]);
  expect(updates).toEqual([]);
});

test("removing a text in a cut frees bound arrows where they show, not where they were stored", () => {
  const text: CutFigure = { id: "t", kind: "text", x: 0.5, y: 0.5, text: "Look" };

  const tie: CutFigure = {
    id: "a",
    kind: "arrow",
    start: { x: 0.1, y: 0.1 },
    end: { x: 0.9, y: 0.9, to: "t" },
  };

  const geoms = [text, tie].map((figure) => cutFigureToGeom(figure, frame));
  const [, arrow] = geoms;

  if (arrow?.kind !== "arrow") throw new Error("The tie is an arrow");
  const shown = resolveConnector(arrow, lookupOf(figureBoxes(geoms, figureMeasure))).end;
  const { updates } = board([]);

  commitText(edit(cutFigureToGeom(text, frame), cut), "", { text: "Look", rev: undefined });

  const [after] = updates[0]?.([text, tie]) ?? [];

  expect(after?.id).toBe("a");

  if (after?.kind !== "arrow") throw new Error("The tie stays an arrow");
  expect(after.end.to).toBe(undefined);
  expect(after.end.x).toBeCloseTo(shown.x / frame.width, 3);
  expect(after.end.y).toBeCloseTo(shown.y / frame.height, 3);
});

const space: GestureSpace = {
  key: canvas,
  scale: 1,
  frame: undefined,
  figures: [],
  targets: [],
  stored: new Map(),
  items: new Map(),
  toSpace: (point) => point,
};

const copy: FigureGeom = { id: "copy", kind: "rect", style, x: 0, y: 0, w: 10, h: 10 };

test("Alt-drag copies are selected once saved, unless the selection changed meanwhile", async () => {
  const change = { kind: "change", figures: [copy], items: undefined, select: ["copy"] } as const;
  const saving = later();
  const { ctx, selections } = board([], saving.commit);

  applyOutcome(change, space, ctx, frames);

  expect(selections).toEqual([]);
  saving.settle(true);
  await settled();

  expect(selections).toEqual([["copy"]]);

  const slow = later();
  const moved = board([], slow.commit);
  applyOutcome(change, space, moved.ctx, frames);
  figureEngine.setContext({ ...moved.ctx, selected: ["note"] });
  slow.settle(true);
  await settled();

  expect(moved.selections).toEqual([]);

  const refused = board([], () => Promise.resolve(false));
  applyOutcome(change, space, refused.ctx, frames);
  await settled();

  expect(refused.selections).toEqual([]);
});

test("a write that throws or rejects counts as not saved", async () => {
  const create = { kind: "create", geom: copy } as const;

  const thrown = board([], () => {
    throw new Error("queue broke");
  });

  expect(() => applyOutcome(create, space, thrown.ctx, frames)).not.toThrow();

  const rejected = board([], () => Promise.reject(new Error("queue broke")));
  applyOutcome(create, space, rejected.ctx, frames);
  await settled();

  expect([...thrown.selections, ...rejected.selections]).toEqual([]);
});

test("a board's previews and late saves end with the board", async () => {
  const saving = later();
  const { ctx, selections } = board([], saving.commit);
  const change = { kind: "change", figures: [copy], items: undefined, select: ["copy"] } as const;

  applyOutcome(change, space, ctx, frames);
  figureEngine.setLive(overlay(canvas, { figures: [copy] }));
  figureEngine.setDraft({ space: canvas, geom: copy });
  figureEngine.reset();

  const next = board([]);
  let notified = 0;

  const stop = figureEngine.subscribe(() => {
    notified += 1;
  });

  saving.settle(true);
  await settled();
  stop();

  expect([figureEngine.live(), figureEngine.draft()]).toEqual([undefined, undefined]);
  expect(notified).toBe(0);
  expect([...selections, ...next.selections]).toEqual([]);
});

const memo = { kind: "note", id: "memo", x: 100, y: 40, w: 120, h: 80, text: "Plan" } as const;

const memoBox: BindBox = { target: { item: "memo" }, ...memo, outline: "roundrect" };

const notes: GestureSpace = {
  ...space,
  targets: [memoBox],
  items: new Map<string, CanvasItem>([["memo", { ...memo, rev: 3 }]]),
};

test("moving a selected note writes it against its revision at the press", () => {
  const { ctx, writes } = board([]);
  const items = { ids: ["memo"], dx: 20.4, dy: -10, copies: undefined };

  applyOutcome({ kind: "change", figures: [], items, select: undefined }, notes, ctx, frames);

  expect(writes).toEqual([[{ op: "move", id: "memo", x: 120, y: 30, expected: { rev: 3 } }]]);
});

test("Alt-drag copies selected notes in the same write, under the ids copied arrows bind to", () => {
  const { ctx, writes } = board([]);

  const tie: FigureGeom = {
    id: "tie-copy",
    kind: "arrow",
    style,
    bend: 0,
    start: { point: { x: 0, y: 80 } },
    end: { point: { x: 145, y: 80 }, bind: { target: { item: "memo-copy" } } },
  };

  const items = { ids: ["memo"], dx: 50, dy: 0, copies: new Map([["memo", "memo-copy"]]) };
  const select = ["tie-copy", "memo-copy"];

  applyOutcome({ kind: "change", figures: [tie], items, select }, notes, ctx, frames);

  const [ops = []] = writes;
  const arrow = ops.find((op) => op.op === "put" && op.item.id === "tie-copy");

  expect(ops.filter((op) => op.op !== "put" || op.item.id !== "tie-copy")).toEqual([
    { op: "put", item: { ...memo, id: "memo-copy", x: 150 }, expected: { absent: true } },
  ]);

  expect(arrow?.op === "put" && arrow.item.kind === "arrow" && arrow.item.end.bind?.to).toBe(
    "memo-copy",
  );
});
