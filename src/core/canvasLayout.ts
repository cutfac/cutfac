import { Option, Schema } from "effect";

import type { CanvasRequest } from "./canvasChange.ts";
import { FigureKind, isFigure } from "./canvasFigure.ts";
import { storedFigureBounds } from "./figureAdapt.ts";
import { lineOverrun } from "./lineTiming.ts";
import type { Planning } from "./planning.ts";
import { canvasOf, type CanvasItem } from "./planningCanvas.ts";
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
  Schema.Struct({ id: Schema.String, kind: FigureKind, ...box }),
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
  "Canvas units. x grows right, y grows down; x and y are an item's top-left corner. Keep items at least 24 units apart.";

function shotSummary(shot: Shot) {
  const needs = lineOverrun(shot.line, shot.seconds);

  return {
    ...(shot.id !== undefined && { id: shot.id }),
    visual: shot.visual,
    line: shot.line,
    purpose: shot.purpose,
    seconds: shot.seconds,
    ...(Option.isSome(needs) && { lineNeeds: needs.value }),
  };
}

function rowPlan(book: Planning, versionId: string) {
  const draft = book.drafts.find((entry) => entry.base === versionId);

  if (draft?.value.kind === "board") return draft.value.plan;
  const version = book.versions.find((entry) => entry.id === versionId);

  return version?.value.kind === "board" ? version.value.plan : undefined;
}

function layoutItem(book: Planning, item: CanvasItem): LayoutItem {
  if (isFigure(item)) return { id: item.id, kind: item.kind, ...storedFigureBounds(item) };

  switch (item.kind) {
    case "note": {
      const size = freeItemSize(item);

      return {
        id: item.id,
        kind: "note",
        x: item.x,
        y: item.y,
        w: size.width,
        h: size.height,
        text: item.text,
      };
    }

    case "reference": {
      const size = freeItemSize(item);

      return {
        id: item.id,
        kind: "reference",
        x: item.x,
        y: item.y,
        w: size.width,
        h: size.height,
        path: item.path,
      };
    }

    case "cut": {
      const size = freeItemSize(item);

      return {
        id: item.id,
        kind: "cut",
        x: item.x,
        y: item.y,
        w: size.width,
        h: size.height,
        shot: shotSummary(item.shot),
      };
    }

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
        cuts: shots.map((shot, index) => {
          const position = cutPosition(index);

          return {
            number: index + 1,
            ...shotSummary(shot),
            x: item.x + position.x,
            y: item.y + position.y,
            w: CUT_WIDTH,
            h: CUT_HEIGHT,
          };
        }),
      };
    }
  }
}

/** Every canvas item with its box in canvas units, rows with their cuts, for agents and highlights. */
export function canvasLayout(book: Planning): CanvasLayout {
  const items = canvasOf(book).items.map((item) => layoutItem(book, item));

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

  const changedSinceRequest = checkIds.filter((id) => {
    const item = itemById.get(id);

    return item !== undefined && (item.rev ?? 0) > request.revision;
  });

  return {
    revision: request.revision,
    whole: request.selected.length === 0,
    selected,
    missing,
    changedSinceRequest,
  };
}
