import { expect, test } from "bun:test";

import { Option, Result, Schema } from "effect";

import { applyCanvasEdit, CanvasEdit } from "../src/core/canvasChange.ts";
import { CanvasEditOp } from "../src/core/canvasEditOps.ts";
import { CanvasArrow, type CanvasFigure } from "../src/core/canvasFigure.ts";
import { editFigure } from "../src/core/canvasFigureEdit.ts";
import {
  canvasLayout,
  canvasLookup,
  canvasSelection,
  LayoutItem,
} from "../src/core/canvasLayout.ts";
import { canvasInstructions } from "../src/core/canvasPrompt.ts";
import { creativeInstructions, type CreativeRequest } from "../src/core/creative.ts";
import { CutArrow } from "../src/core/cutFigure.ts";
import {
  canvasFigureToGeom,
  cutFigureToGeom,
  geomToCanvasFigure,
  geomToCutFigure,
} from "../src/core/figureAdapt.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { planningInstructions, StoryboardEdit } from "../src/core/storyboard.ts";
import {
  clipboardText,
  copyCanvas,
  copyCut,
  pasteCanvas,
  pasteCut,
  readFigures,
} from "../web/src/components/editor/figures/figure-clipboard.ts";
import { shotOf } from "./adoptionFixtures.ts";

const cut = {
  kind: "arrow",
  id: "pan",
  start: { x: 0, y: 0 },
  end: { x: 0.75, y: 0.5 },
} as const;

const arrow = { ...cut, x: 20, y: 10, end: { x: 120, y: 40 } };

const frame = { width: 240, height: 128 };

const roundTrip = (clipboard: ReturnType<typeof copyCanvas>) =>
  Option.getOrThrow(Option.flatMap(clipboardText(clipboard), readFigures));

test("saved arrows retain motion through geometry edits and leave legacy arrows untagged", () => {
  for (const motion of [undefined, "camera", "subject", "entrance"] as const) {
    const tag = motion === undefined ? {} : { motion };
    const canvasData = { ...arrow, ...tag };
    const cutData = { ...cut, ...tag };
    const canvasGeom = canvasFigureToGeom(Schema.decodeSync(CanvasArrow)(canvasData));
    const cutGeom = cutFigureToGeom(Schema.decodeSync(CutArrow)(cutData), frame);
    expect(geomToCanvasFigure(canvasGeom)).toStrictEqual(canvasData);
    expect(geomToCutFigure(cutGeom, frame)).toStrictEqual(cutData);
    expect(
      Schema.encodeSync(CanvasArrow)(Schema.decodeSync(CanvasArrow)(canvasData)),
    ).toStrictEqual(canvasData);
    expect(Schema.encodeSync(CutArrow)(Schema.decodeSync(CutArrow)(cutData))).toStrictEqual(
      cutData,
    );

    if (motion === undefined) {
      expect(canvasGeom).not.toHaveProperty("motion");
      expect(cutGeom).not.toHaveProperty("motion");
    }
  }

  expect(() => Schema.decodeUnknownSync(CanvasArrow)({ ...arrow, motion: "exit" })).toThrow();
  expect(() => Schema.decodeUnknownSync(CutArrow)({ ...cut, motion: "exit" })).toThrow();
});

function apply(items: readonly CanvasItem[], ops: CanvasEdit["ops"]) {
  return applyCanvasEdit({
    canvas: { items },
    request: { selected: [], revision: 3 },
    edit: Schema.decodeSync(CanvasEdit)({ ops }),
    feedback: "motion",
    stamp: 4,
    at: "now",
  });
}

test("an add with a different motion is not a retry; style changes and clears motion alongside ink", () => {
  const figure = { ...cut, end: arrow.end, motion: "camera" } as const;
  const { canvas } = Result.getOrThrow(apply([], [{ op: "add", figure }]));
  expect(canvas.items[0]).toMatchObject({ motion: "camera" });
  const conflict = apply(canvas.items, [{ op: "add", figure: { ...figure, motion: "subject" } }]);
  expect(Result.isFailure(conflict)).toBeTrue();

  const style = { op: "style", id: "pan" } as const;

  const result = Result.getOrThrow(
    apply([arrow], [{ ...style, motion: "entrance", color: "red" }]),
  );

  expect(result.canvas.items[0]).toMatchObject({ motion: "entrance", color: "red" });

  const onlySet = Result.getOrThrow(apply([arrow], [{ ...style, motion: "subject" }]));
  expect(onlySet.canvas.items[0]).toMatchObject({ motion: "subject" });

  const cleared = Result.getOrThrow(
    apply([{ ...arrow, motion: "subject" }], [{ ...style, motion: null }]),
  );

  expect(cleared.canvas.items[0]).not.toHaveProperty("motion");

  const clearedWithStyle = Result.getOrThrow(
    apply([{ ...arrow, motion: "subject" }], [{ ...style, motion: null, size: "l" }]),
  );

  expect(clearedWithStyle.canvas.items[0]).not.toHaveProperty("motion");
  expect(clearedWithStyle.canvas.items[0]).toMatchObject({ size: "l" });
});

test("layout items carry motion on arrows only", () => {
  const items: CanvasItem[] = [
    { ...arrow, id: "tagged", motion: "camera" },
    { ...arrow, id: "plain", y: 50 },
  ];

  const layout = canvasLayout({
    version: 1,
    created: "now",
    versions: [],
    drafts: [],
    canvas: { items },
  });

  const tagged = layout.items.find((item) => item.id === "tagged");
  const plain = layout.items.find((item) => item.id === "plain");

  expect(tagged).toMatchObject({ kind: "arrow", motion: "camera" });
  expect(plain).not.toHaveProperty("motion");
});

test("setting or clearing motion on non-arrows refuses the edit", () => {
  for (const item of [
    { ...arrow, kind: "line" },
    { kind: "rect", id: "box", x: 0, y: 0, w: 30, h: 40 },
  ] as const) {
    const result = apply(
      [item],
      [{ op: "style", id: item.id, motion: item.kind === "line" ? null : "camera" }],
    );

    expect(Result.isFailure(result) && result.failure.message).toContain(
      "Only arrows support a motion tag.",
    );
  }
});

test("selected canvas and shot arrows tell the agent what moves, even without prose", () => {
  const items = [{ ...arrow, motion: "subject" }] as const;

  const selection = canvasSelection(
    { version: 1, created: "now", versions: [], drafts: [], canvas: { items } },
    { selected: ["pan"], revision: 0 },
  );

  expect(Schema.encodeSync(LayoutItem)(selection.selected[0]!)).toMatchObject({
    motion: "subject",
  });
  const canvas = canvasInstructions(selection, "English", false).join("\n");
  expect(canvas).toContain('"motion":"subject"');
  expect(canvas).toContain("motion only on arrow, null clears it");
  expect(canvas).toContain("arrow motion camera|subject|entrance");
  const shot = { ...shotOf("s1", 1), figures: [{ ...cut, motion: "entrance" }] };

  const edit = Schema.decodeUnknownSync(StoryboardEdit)({
    selected: [1],
    figures: ["pan"],
    plan: { title: "Door", why: "Open", shots: [shot] },
  });

  const storyboard = planningInstructions("English", edit).join("\n");
  expect(storyboard).toContain('"motion":"entrance"');
  expect(storyboard).toContain("arrow motion camera|subject|entrance");

  for (const prompt of [canvas, storyboard]) {
    expect(prompt).toContain("Arrow motion tags define movement intent");
    expect(prompt).toContain("camera = camera movement (pan/tilt/push/pull)");
    expect(prompt).toContain("subject = subject movement along the path");
    expect(prompt).toContain("entrance = direction a subject enters the frame");
  }
});

test("an arrow's motion survives connect, move, label writes and clipboard transfers", () => {
  const tagged = Schema.decodeSync(CanvasArrow)({ ...arrow, motion: "entrance" });
  const boxItem: CanvasItem = { kind: "rect", id: "target", x: 200, y: 100, w: 60, h: 30 };
  const lookup = canvasLookup([tagged, boxItem]);
  const decodeOp = Schema.decodeSync(CanvasEditOp);

  const edit = (item: CanvasFigure, input: Parameters<typeof decodeOp>[0]) => {
    const decoded = decodeOp(input);

    if (decoded.op === "add" || decoded.op === "remove" || decoded.op === "cut")
      throw new Error(`Unexpected ${decoded.op}`);

    return Result.getOrThrow(editFigure(item, decoded, lookup));
  };

  const connected = edit(tagged, {
    op: "connect",
    id: "pan",
    end: { x: 150, y: 60 },
    bend: 12,
  });

  expect(connected).toMatchObject({ kind: "arrow", motion: "entrance", bend: 12 });
  const connectedGeom = canvasFigureToGeom(connected);
  expect(connectedGeom.kind === "arrow" && connectedGeom.end.point).toEqual({ x: 150, y: 60 });

  const moved = edit(connected, { op: "move", id: "pan", x: 30, y: 20 });
  expect(moved).toMatchObject({ kind: "arrow", motion: "entrance" });
  expect(moved).not.toEqual(connected);

  const labelled = edit(moved, { op: "write", id: "pan", text: "Push in" });
  expect(labelled).toMatchObject({ kind: "arrow", motion: "entrance", text: "Push in" });

  const cleared = edit(labelled, { op: "write", id: "pan", text: "" });
  expect(cleared).toMatchObject({ kind: "arrow", motion: "entrance" });
  expect(cleared).not.toHaveProperty("text");

  const view = { x: 0, y: 0, w: 500, h: 500 };
  const cutFrame = { width: 240, height: 128 };

  const canvasRead = roundTrip(copyCanvas([cleared], canvasLookup([cleared])));
  expect(pasteCanvas(canvasRead, view, false)).toEqual([
    expect.objectContaining({ kind: "arrow", motion: "entrance" }),
  ]);
  expect(Option.getOrThrow(pasteCut(canvasRead, cutFrame, false))).toEqual([
    expect.objectContaining({ kind: "arrow", motion: "entrance" }),
  ]);

  const cutTagged = {
    kind: "arrow",
    id: "move",
    start: { x: 0, y: 0.5 },
    end: { x: 1, y: 0.5 },
    motion: "entrance",
  } as const;

  const cutRead = roundTrip(copyCut([cutTagged], [cutTagged], cutFrame));
  expect(pasteCanvas(cutRead, view, false)).toEqual([
    expect.objectContaining({ kind: "arrow", motion: "entrance" }),
  ]);
  expect(Option.getOrThrow(pasteCut(cutRead, cutFrame, false))).toEqual([
    expect.objectContaining({ kind: "arrow", motion: "entrance" }),
  ]);
});

test("production and adoption prompts carry arrow motion semantics when a cut has figures", () => {
  const request: CreativeRequest = {
    kind: "produce",
    base: "v1",
    row: "main",
    plan: {
      title: "Door",
      why: "Open",
      shots: [{ ...shotOf("s1", 1), figures: [{ ...cut, motion: "camera" }] }],
    },
  };

  const variants: readonly CreativeRequest[] = [
    request,
    { ...request, adopt: { shots: ["s1"], revision: "r1" } },
  ];

  for (const variant of variants) {
    const prompt = creativeInstructions(variant, "English").join("\n");
    expect(prompt).toContain('"motion":"camera"');
    expect(prompt).toContain("Arrow motion tags define movement intent");
    expect(prompt).toContain("camera = camera movement (pan/tilt/push/pull)");
    expect(prompt).toContain("subject = subject movement along the path");
    expect(prompt).toContain("entrance = direction a subject enters the frame");
  }
});
