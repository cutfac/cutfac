import { Option, Schema } from "effect";

import type { CanvasRequest } from "./canvasChange.ts";
import { BindTarget, FigureKind, isFigure } from "./canvasFigure.ts";
import { canvasFingerprint } from "./canvasFingerprint.ts";
import { CutFigures } from "./cutFigure.ts";
import { canvasFigureToGeom, storedFigureBounds } from "./figureAdapt.ts";
import { boxBindBox, figureBounds, resolveConnector } from "./figureGeometry.ts";
import {
  ArrowMotion,
  DEFAULT_FIGURE_STYLE,
  FigureColor,
  FigureFill,
  FigureSize,
  type BindLookup,
  type FigureGeom,
  type GeomTerminal,
  type Point,
} from "./figureModel.ts";
import { lineOverrun } from "./lineTiming.ts";
import type { Planning } from "./planning.ts";
import { canvasOf, type CanvasItem, type CanvasRow } from "./planningCanvas.ts";
import type { Shot } from "./storyboard.ts";

export const CUT_WIDTH = 266;

export const CUT_HEIGHT = 312;

export const CUT_GAP = 36;

export const ROW_PAD = 16;

export const ROW_HEADER = 64;

export const NOTE_WIDTH = 240;

export const NOTE_HEIGHT = 176;

export const REFERENCE_WIDTH = 220;

export const REFERENCE_HEIGHT = 176;

export interface Size {
  readonly width: number;
  readonly height: number;
}

export function rowSize(count: number): Size {
  const slots = Math.max(1, count);

  return {
    width: ROW_PAD * 2 + slots * CUT_WIDTH + Math.max(0, slots - 1) * CUT_GAP,
    height: ROW_HEADER + CUT_HEIGHT + ROW_PAD,
  };
}

export function cutPosition(index: number) {
  return { x: ROW_PAD + index * (CUT_WIDTH + CUT_GAP), y: ROW_HEADER };
}

/** Size of a free item; a note may carry its own w/h. Rows depend on their cut count, see rowSize. */
export function freeItemSize(item: Exclude<CanvasItem, { kind: "row" }>): Size {
  if (isFigure(item)) {
    const { w, h } = storedFigureBounds(item);

    return { width: w, height: h };
  }

  switch (item.kind) {
    case "note":
      return { width: item.w ?? NOTE_WIDTH, height: item.h ?? NOTE_HEIGHT };
    case "cut":
      return { width: CUT_WIDTH, height: CUT_HEIGHT };
    case "reference":
      return { width: REFERENCE_WIDTH, height: REFERENCE_HEIGHT };
  }
}

const box = { x: Schema.Finite, y: Schema.Finite, w: Schema.Finite, h: Schema.Finite };

const LayoutShot = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  visual: Schema.String,
  line: Schema.String,
  purpose: Schema.String,
  seconds: Schema.Finite,
  lineNeeds: Schema.optionalKey(Schema.Finite),
  figures: Schema.optionalKey(CutFigures),
});

const layoutTerminal = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  to: Schema.optionalKey(BindTarget),
});

export const LayoutItem = Schema.Union([
  Schema.Struct({ id: Schema.String, kind: Schema.Literal("note"), ...box, text: Schema.String }),
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("reference"),
    ...box,
    path: Schema.String,
  }),
  Schema.Struct({ id: Schema.String, kind: Schema.Literal("cut"), ...box, shot: LayoutShot }),
  Schema.Struct({
    id: Schema.String,
    kind: FigureKind,
    motion: Schema.optionalKey(ArrowMotion),
    ...box,
    color: Schema.optionalKey(FigureColor),
    size: Schema.optionalKey(FigureSize),
    fill: Schema.optionalKey(FigureFill),
    text: Schema.optionalKey(Schema.String),
    start: Schema.optionalKey(layoutTerminal),
    end: Schema.optionalKey(layoutTerminal),
    bend: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("row"),
    ...box,
    version: Schema.String,
    current: Schema.Boolean,
    title: Schema.String,
    cuts: Schema.Array(Schema.Struct({ number: Schema.Int, ...box, ...LayoutShot.fields })),
  }),
]);

export type LayoutItem = typeof LayoutItem.Type;

export const CanvasLayout = Schema.Struct({
  units: Schema.String,
  bounds: Schema.NullOr(Schema.Struct(box)),
  items: Schema.Array(LayoutItem),
});

export type CanvasLayout = typeof CanvasLayout.Type;

export const CanvasSelectionView = Schema.Struct({
  revision: Schema.Int,
  whole: Schema.Boolean,
  selected: Schema.Array(LayoutItem),
  missing: Schema.Array(Schema.String),
  changedSinceRequest: Schema.Array(Schema.String),
});

export type CanvasSelectionView = typeof CanvasSelectionView.Type;

const UNITS =
  "Canvas units. x grows right, y grows down; x/y are the visible box's top-left corner. Keep items at least 24 units apart. Arrow and line ends are absolute; figures inside cuts use frame fractions.";

function shotSummary(shot: Shot) {
  const needs = lineOverrun(shot.line, shot.seconds);

  return {
    ...(shot.id !== undefined && { id: shot.id }),
    visual: shot.visual,
    line: shot.line,
    purpose: shot.purpose,
    seconds: shot.seconds,
    ...(Option.isSome(needs) && { lineNeeds: needs.value }),
    ...(shot.figures !== undefined && { figures: shot.figures }),
  };
}

function rowPlan(book: Planning, versionId: string) {
  const draft = book.drafts.find((entry) => entry.base === versionId);

  if (draft?.value.kind === "board") return draft.value.plan;
  const version = book.versions.find((entry) => entry.id === versionId);

  return version?.value.kind === "board" ? version.value.plan : undefined;
}

function cutBox(row: CanvasRow, index: number) {
  const position = cutPosition(index);

  return { x: row.x + position.x, y: row.y + position.y, w: CUT_WIDTH, h: CUT_HEIGHT };
}

function freeBox(item: Exclude<CanvasItem, CanvasRow>) {
  const { width, height } = freeItemSize(item);

  return { x: item.x, y: item.y, w: width, h: height };
}

/** Look up against the live items so an edit sees moves and additions earlier in its own ops. */
export function canvasLookup(items: readonly CanvasItem[], book?: Planning): BindLookup {
  return (target) => {
    const id = "item" in target ? target.item : target.row;
    const item = items.find((entry) => entry.id === id);

    if (item === undefined) return undefined;

    if ("row" in target) {
      if (item.kind !== "row" || book === undefined) return undefined;
      const shots = rowPlan(book, item.version)?.shots ?? [];
      const index = shots.findIndex((shot) => shot.id === target.cut);

      if (index < 0) return undefined;

      return { ...cutBox(item, index), target, outline: "roundrect", radius: 24 };
    }

    if (item.kind === "row") return undefined;

    if (!isFigure(item)) return { ...freeBox(item), target, outline: "roundrect", radius: 24 };
    const geom = canvasFigureToGeom(item);

    return geom.kind === "arrow" || geom.kind === "line" ? undefined : boxBindBox(geom);
  };
}

function visibleEnd({ bind }: GeomTerminal, point: Point, lookup: BindLookup) {
  if (bind === undefined || lookup(bind.target) === undefined) return point;

  return { ...point, to: "item" in bind.target ? bind.target.item : bind.target };
}

function figureLayout(geom: FigureGeom, lookup: BindLookup): LayoutItem {
  const { id, kind, style } = geom;

  const base = {
    id,
    kind,
    ...(style.color !== DEFAULT_FIGURE_STYLE.color && { color: style.color }),
    ...(style.size !== DEFAULT_FIGURE_STYLE.size && { size: style.size }),
    ...(kind !== "line" && geom.text !== undefined && { text: geom.text }),
  };

  if (kind !== "arrow" && kind !== "line")
    return {
      ...base,
      ...figureBounds(geom, lookup),
      ...(style.fill !== DEFAULT_FIGURE_STYLE.fill && { fill: style.fill }),
    };

  const visible = resolveConnector(geom, lookup);

  return {
    ...base,
    ...visible.bounds,
    ...(geom.kind === "arrow" && geom.motion !== undefined && { motion: geom.motion }),
    start: visibleEnd(geom.start, visible.start, lookup),
    end: visibleEnd(geom.end, visible.end, lookup),
    ...(geom.bend !== 0 && { bend: geom.bend }),
  };
}

function layoutItem(book: Planning, item: CanvasItem, lookup: BindLookup): LayoutItem {
  if (isFigure(item)) return figureLayout(canvasFigureToGeom(item), lookup);

  const { id, kind } = item;

  switch (kind) {
    case "note":
      return { id, kind, ...freeBox(item), text: item.text };
    case "reference":
      return { id, kind, ...freeBox(item), path: item.path };
    case "cut":
      return { id, kind, ...freeBox(item), shot: shotSummary(item.shot) };
    case "row": {
      const plan = rowPlan(book, item.version);
      const shots = plan?.shots ?? [];
      const size = rowSize(shots.length);

      return {
        id: item.id,
        kind: "row",
        x: item.x,
        y: item.y,
        w: size.width,
        h: size.height,
        version: item.version,
        current: item.version === book.current,
        title: plan?.title ?? "",
        cuts: shots.map((shot, index) => ({
          number: index + 1,
          ...shotSummary(shot),
          ...cutBox(item, index),
        })),
      };
    }
  }
}

/** Every canvas item with its box in canvas units, rows with their cuts, for agents and highlights. */
export function canvasLayout(book: Planning): CanvasLayout {
  const canvas = canvasOf(book);
  const lookup = canvasLookup(canvas.items, book);
  const items = canvas.items.map((item) => layoutItem(book, item, lookup));

  if (items.length === 0) return { units: UNITS, bounds: null, items };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const item of items) {
    minX = Math.min(minX, item.x);
    minY = Math.min(minY, item.y);
    maxX = Math.max(maxX, item.x + item.w);
    maxY = Math.max(maxY, item.y + item.h);
  }

  return {
    units: UNITS,
    bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    items,
  };
}

/** The request's selected items as they are now, plus which are gone or changed since it was sent. */
export function canvasSelection(book: Planning, request: CanvasRequest): CanvasSelectionView {
  const canvas = canvasOf(book);
  const layout = canvasLayout(book).items;
  const layoutById = new Map(layout.map((item) => [item.id, item]));
  const itemById = new Map(canvas.items.map((item) => [item.id, item]));
  const selected: LayoutItem[] = [];
  const missing: string[] = [];

  for (const id of request.selected) {
    const item = layoutById.get(id);

    if (item === undefined) missing.push(id);
    else selected.push(item);
  }

  const checkIds =
    request.selected.length > 0 ? request.selected : canvas.items.map((item) => item.id);

  const seen = request.fingerprints;

  const changedSinceRequest = checkIds.filter((id) => {
    const item = itemById.get(id);

    if (item === undefined) return false;

    return (
      (item.rev ?? 0) > request.revision ||
      (seen !== undefined && seen[id] !== canvasFingerprint(item))
    );
  });

  return {
    revision: request.revision,
    whole: request.selected.length === 0,
    selected,
    missing,
    changedSinceRequest,
  };
}
