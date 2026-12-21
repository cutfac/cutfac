import { Option, Schema } from "effect";

import {
  isFigure,
  type CanvasFigure,
  type Terminal,
} from "../../../../../src/core/canvasFigure.ts";
import { canvasLookup, freeItemSize } from "../../../../../src/core/canvasLayout.ts";
import { CutFigures, type CutFigure, type CutTerminal } from "../../../../../src/core/cutFigure.ts";
import {
  canvasFigureToGeom,
  cutFigureToGeom,
  geomToCanvasFigure,
  geomToCutFigure,
} from "../../../../../src/core/figureAdapt.ts";
import { figureBounds, freezeBindings } from "../../../../../src/core/figureGeometry.ts";
import {
  CUT_FRAME_WIDTH,
  targetKey,
  type BindLookup,
  type FrameSpace,
  type Point,
  type Rect,
} from "../../../../../src/core/figureModel.ts";
import { PlanningCanvas, type CanvasItem } from "../../../../../src/core/planningCanvas.ts";
import { figureMeasure } from "./figure-text.ts";

const marker = "figures/1";

const cutfac = Schema.Literal(marker);

const Clipboard = Schema.Union([
  Schema.Struct({
    cutfac,
    space: Schema.Literal("canvas"),
    items: PlanningCanvas.fields.items.check(
      Schema.isMinLength(1),
      Schema.makeFilter((items) => items.every((item) => item.kind !== "row")),
    ),
  }),
  Schema.Struct({
    cutfac,
    space: Schema.Literal("cut"),
    height: Schema.Finite.check(Schema.isGreaterThan(0)),
    figures: CutFigures.check(Schema.isMinLength(1)),
  }),
]);

export type FigureClipboard = typeof Clipboard.Type;

export const readFigures = Schema.decodeUnknownOption(Schema.fromJsonString(Clipboard));

/** The clipboard text, only when it reads back as figures; a cut removes nothing otherwise. */
export function clipboardText(content: FigureClipboard): Option.Option<string> {
  const text = JSON.stringify(content);

  return Option.as(readFigures(text), text);
}

/** A board item may carry the rev shown for a pending write; a paste gives every copy a new one. */
function unstamped(item: CanvasItem): CanvasItem {
  const { rev: _, ...rest } = item;

  return rest;
}

function cutItems(figures: readonly CutFigure[], frame: FrameSpace): CanvasFigure[] {
  return figures.map((figure) => geomToCanvasFigure(cutFigureToGeom(figure, frame)));
}

/** Keep only bindings within the retained group. Resolve against the board before anything leaves. */
function freezeOutside(
  retained: readonly CanvasItem[],
  lookup: BindLookup,
): Map<string, CanvasFigure> {
  const kept = new Set(retained.map((item) => item.id));

  const arrows = retained.flatMap((item) =>
    item.kind === "arrow" ? [canvasFigureToGeom(item)] : [],
  );

  const removed = new Set<string>();

  for (const arrow of arrows) {
    if (arrow.kind !== "arrow") continue;

    for (const { bind } of [arrow.start, arrow.end]) {
      if (bind && ("row" in bind.target || !kept.has(bind.target.item)))
        removed.add(targetKey(bind.target));
    }
  }

  const changes = freezeBindings(arrows, removed, lookup);

  return new Map(changes.map((geom) => [geom.id, geomToCanvasFigure(geom)]));
}

export function retainedCutFigures(
  all: readonly CutFigure[],
  retained: readonly CutFigure[],
  frame: FrameSpace,
): readonly CutFigure[] {
  const changes = freezeOutside(cutItems(retained, frame), canvasLookup(cutItems(all, frame)));

  return retained.map((figure) => {
    const change = changes.get(figure.id);

    return change ? geomToCutFigure(canvasFigureToGeom(change), frame) : figure;
  });
}

export function copyCanvas(items: readonly CanvasItem[], lookup: BindLookup): FigureClipboard {
  const changes = freezeOutside(items, lookup);

  return {
    cutfac: marker,
    space: "canvas",
    items: items.map((item) => unstamped(changes.get(item.id) ?? item)),
  };
}

export function copyCut(
  figures: readonly CutFigure[],
  selected: readonly CutFigure[],
  frame: FrameSpace,
): FigureClipboard {
  return {
    cutfac: marker,
    space: "cut",
    height: frame.height,
    figures: retainedCutFigures(figures, selected, frame),
  };
}

function bounds(items: readonly CanvasItem[]): Rect {
  const lookup = canvasLookup(items);

  const boxes = items.flatMap((item) => {
    if (item.kind === "row") return [];

    if (isFigure(item)) return [figureBounds(canvasFigureToGeom(item), lookup, figureMeasure)];
    const { width, height } = freeItemSize(item);

    return [{ x: item.x, y: item.y, w: width, h: height }];
  });

  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));

  return {
    x,
    y,
    w: Math.max(...boxes.map((box) => box.x + box.w)) - x,
    h: Math.max(...boxes.map((box) => box.y + box.h)) - y,
  };
}

const isId = Schema.is(Schema.String);

export interface DuplicatedItems {
  items: CanvasItem[];
  /** Original id → copy id. */
  ids: ReadonlyMap<string, string>;
}

/** Fresh copies moved by `offset`, with bindings among them remapped. */
export function duplicateItems(items: readonly CanvasItem[], offset: Point): DuplicatedItems {
  const ids = new Map(items.map(({ id }) => [id, crypto.randomUUID()]));

  function remap({ x, y, bind }: Terminal): Terminal {
    const to = bind && isId(bind.to) && ids.get(bind.to);

    return to ? { x, y, bind: { ...bind, to } } : { x, y };
  }

  const copies = items.map((source): CanvasItem => {
    const { rev: _, ...item } = source;
    const next = { ...item, id: ids.get(item.id)!, x: item.x + offset.x, y: item.y + offset.y };

    if (next.kind === "arrow") return { ...next, start: remap(next.start), end: remap(next.end) };

    if (next.kind === "cut") return { ...next, shot: { ...next.shot, id: crypto.randomUUID() } };

    return next;
  });

  return { items: copies, ids };
}

const duplicateOffset = { x: 10, y: 10 };

function cutCopies(
  entries: readonly CutFigure[],
  frame: FrameSpace,
  duplicate: boolean,
): CutFigure[] {
  const ids = new Map(entries.map(({ id }) => [id, crypto.randomUUID()]));
  const dx = duplicate ? duplicateOffset.x / frame.width : 0;
  const dy = duplicate ? duplicateOffset.y / frame.height : 0;

  const remap = (end: CutTerminal): CutTerminal => ({
    ...end,
    x: end.x + dx,
    y: end.y + dy,
    ...(end.to !== undefined && { to: ids.get(end.to)! }),
  });

  return entries.map((item) => {
    const id = ids.get(item.id)!;

    if (item.kind === "arrow" || item.kind === "line")
      return { ...item, id, start: remap(item.start), end: remap(item.end) };

    return { ...item, id, x: item.x + dx, y: item.y + dy };
  });
}

export function pasteCanvas(
  clipboard: FigureClipboard,
  view: Rect,
  duplicate: boolean,
): CanvasItem[] {
  const items =
    clipboard.space === "canvas"
      ? clipboard.items
      : cutItems(clipboard.figures, { width: CUT_FRAME_WIDTH, height: clipboard.height });

  if (duplicate) return duplicateItems(items, duplicateOffset).items;
  const box = bounds(items);

  const visible =
    clipboard.space === "canvas" &&
    box.x >= view.x &&
    box.y >= view.y &&
    box.x + box.w <= view.x + view.w &&
    box.y + box.h <= view.y + view.h;

  return duplicateItems(
    items,
    visible
      ? { x: 0, y: 0 }
      : {
          x: view.x + (view.w - box.w) / 2 - box.x,
          y: view.y + (view.h - box.h) / 2 - box.y,
        },
  ).items;
}

export function pasteCut(
  clipboard: FigureClipboard,
  frame: FrameSpace,
  duplicate: boolean,
): Option.Option<readonly CutFigure[]> {
  if (clipboard.space === "cut") return Option.some(cutCopies(clipboard.figures, frame, duplicate));
  const { items } = clipboard;

  if (!items.every(isFigure)) return Option.none();
  const box = bounds(items);
  const scale = Math.min(1, frame.width / box.w, frame.height / box.h);
  const units = { width: frame.width / scale, height: frame.height / scale };

  const offset = {
    x: (units.width - box.w) / 2 - box.x,
    y: (units.height - box.h) / 2 - box.y,
  };

  const figures = duplicateItems(items, offset).items.flatMap((item) => {
    if (!isFigure(item)) return [];

    return [geomToCutFigure(canvasFigureToGeom(item), units)];
  });

  return Option.some(figures);
}
