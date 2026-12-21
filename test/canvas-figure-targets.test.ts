import { expect, test } from "bun:test";

import { Option, Result } from "effect";

import type { CanvasFigure } from "../src/core/canvasFigure.ts";
import { applyCanvasOps } from "../src/core/planningCanvas.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import {
  figureSelection,
  followSelection,
  retargetCut,
  selectionTarget,
} from "../web/src/components/editor/figures/figure-targets.ts";
import { MIN_BOX } from "../web/src/lib/box.ts";
import { frame, image } from "./styleFrameFixtures.ts";

const shot = (id: string): Shot => ({
  id,
  seconds: 3,
  sketch: "🌙",
  visual: `${id} visual`,
  line: "",
  purpose: `${id} purpose`,
});

const plan = (title: string, shots: readonly Shot[]): Concept => ({
  title,
  why: "Why",
  shots: [...shots],
});

test("a painted cut sends the clipped, padded figure union without requesting new artwork or mixing spaces", () => {
  const painted: Shot = {
    ...shot("painted"),
    frame: frame([image("hero", 540, 960, 900, 900)]),
    figures: [
      { kind: "rect", id: "left", x: -0.1, y: 0.995, w: 0.15, h: 0.02 },
      { kind: "ellipse", id: "right", x: 0.4, y: 0.999, w: 0.05, h: 0.01 },
      { kind: "rect", id: "other", x: 0.8, y: 0, w: 0.2, h: 0.2 },
    ],
  };

  const shown = plan("Board", [shot("a"), painted]);

  const pick = figureSelection(
    shown,
    { target: undefined, items: ["note"] },
    ["left", "right"],
    "add",
    { kind: "cut", shotId: "painted" },
  );

  const selected = selectionTarget(shown, pick, { items: [] });

  expect(pick.items).toEqual([]);
  expect(selected).toMatchObject({
    selected: [2],
    shotIds: ["painted"],
    figures: ["left", "right"],
  });
  expect(selected?.region).toMatchObject({ x: 0, y: 1 - MIN_BOX, h: MIN_BOX });
  expect(selected?.region?.w).toBeCloseTo(0.45);
  expect(selected?.styleFrames).toBeUndefined();

  const wholeCut = { target: { selected: [2] }, items: [] } as const;

  expect(selectionTarget(shown, wholeCut, { items: [] })?.styleFrames).toBe(true);
  expect(figureSelection(shown, pick, ["box"], "toggle", { kind: "canvas" })).toEqual({
    target: undefined,
    items: ["box"],
  });
});

test("shift-adding a note preserves a painted cut request, but adding a canvas figure clears it", () => {
  const shown = plan("Board", [{ ...shot("painted"), frame: frame([]) }]);

  const canvas = {
    items: [
      { id: "note", kind: "note", x: 0, y: 0, text: "reference" },
      { id: "box", kind: "rect", x: 5, y: 10, w: 20, h: 30 },
    ],
  } as const;

  const cut = { target: { selected: [1], styleFrames: true }, items: [] } as const;
  const note = figureSelection(shown, cut, ["note"], "toggle", { kind: "canvas" });
  const mixed = figureSelection(shown, note, ["box"], "toggle", { kind: "canvas" });

  expect(selectionTarget(shown, note, canvas)?.styleFrames).toBe(true);
  expect(selectionTarget(shown, mixed, canvas)?.styleFrames).toBeUndefined();
});

test("transferring a cut retargets only its own arrow ends, including an inserted shot with a replacement id", () => {
  const from = { row: "active", cut: "same" };
  const other = { row: "inactive", cut: "same" };
  const at = { x: 0.4, y: 0.2 };

  const figures: CanvasFigure[] = [
    {
      kind: "arrow",
      id: "arrow",
      x: 1,
      y: 2,
      start: { x: 10, y: 10, bind: { to: from, at, exact: true } },
      end: { x: 0, y: 0, bind: { to: other } },
    },
  ];

  const out = retargetCut(figures, from, "loose");
  const detached = Result.getOrThrow(applyCanvasOps({ items: figures }, out, []));
  const arrow = detached.items.find((item) => item.kind === "arrow")!;

  expect(arrow.start.bind).toEqual({ to: "loose", at, exact: true });
  const inserted = { row: "new", cut: "new-id" };
  const back = retargetCut([arrow], "loose", inserted);
  const restored = Result.getOrThrow(applyCanvasOps(detached, back, []));

  expect(restored.items[0]).toMatchObject({
    start: { bind: { to: inserted, at, exact: true } },
    end: { bind: { to: other } },
  });
});

test("a just-pasted figure stays selected before the displayed shot catches up to its draft", () => {
  const rendered = plan("Board", [shot("door")]);
  const region = { x: 0.125, y: 0.25, w: 0.5, h: 0.25 };
  const figure = { kind: "rect", id: "paste", ...region } as const;
  const draft = plan("Board", [{ ...shot("door"), figures: [figure] }]);
  const pick = { selected: [1], shotIds: ["door"], figures: ["paste"], region } as const;

  const selected = Option.getOrThrow(followSelection(rendered, pick, draft));

  expect(selected.figures).toEqual(["paste"]);
  const shifted = { ...figure, x: 0.375 };
  const moved = plan("Board", [{ ...shot("door"), figures: [shifted] }]);
  const adjusted = Option.getOrThrow(followSelection(draft, selected, moved));

  expect(adjusted.region?.x).toBeCloseTo(0.375);
  expect(Option.getOrThrow(followSelection(rendered, adjusted)).figures).toBeUndefined();
});
