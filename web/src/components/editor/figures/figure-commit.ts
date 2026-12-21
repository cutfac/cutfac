import type { CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import type { CutFigure } from "../../../../../src/core/cutFigure.ts";
import { geomToCanvasFigure, geomToCutFigure } from "../../../../../src/core/figureAdapt.ts";
import { freezeBindings } from "../../../../../src/core/figureGeometry.ts";
import {
  targetKey,
  type BindLookup,
  type FigureGeom,
  type FrameSpace,
  type GeomTerminal,
} from "../../../../../src/core/figureModel.ts";
import type { CanvasOp } from "../../../../../src/core/planningCanvas.ts";
import { settleConnector } from "./figure-connector.ts";
import { cutGeom, figureBoxes, lookupOf } from "./figure-resolve.ts";
import { figureMeasure } from "./figure-text.ts";

export const MAX_CUT_FIGURES = 64;

const MAX_BEND = 20_000;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

const at = (value: number) => round(value, 1);

const extent = (value: number) => Math.max(1, at(value));

const terminal = (end: GeomTerminal): GeomTerminal => ({
  ...end,
  point: { x: at(end.point.x), y: at(end.point.y) },
});

const frac = (value: number) => round(clamp(value, -0.5, 1.5), 4);

const fracExtent = (value: number) => round(clamp(value, 0.005, 2), 4);

const fracPoint = <T extends { x: number; y: number }>(end: T): T => ({
  ...end,
  x: frac(end.x),
  y: frac(end.y),
});

function roundCanvas(geom: FigureGeom): FigureGeom {
  switch (geom.kind) {
    case "rect":
    case "ellipse":
      return { ...geom, x: at(geom.x), y: at(geom.y), w: extent(geom.w), h: extent(geom.h) };
    case "text":
      return {
        ...geom,
        x: at(geom.x),
        y: at(geom.y),
        ...(geom.w !== undefined && { w: extent(geom.w) }),
      };
    case "arrow":
    case "line":
      return {
        ...geom,
        start: terminal(geom.start),
        end: terminal(geom.end),
        bend: clamp(at(geom.bend), -MAX_BEND, MAX_BEND),
      };
  }
}

function settle(geom: FigureGeom, lookup: BindLookup): FigureGeom {
  return geom.kind === "arrow" || geom.kind === "line" ? settleConnector(geom, lookup) : geom;
}

export function canvasPutOps(
  changed: readonly FigureGeom[],
  stored: ReadonlyMap<string, CanvasFigure>,
  lookup: BindLookup,
): CanvasOp[] {
  return changed.map((geom) => {
    const prior = stored.get(geom.id);

    return {
      op: "put",
      item: geomToCanvasFigure(roundCanvas(settle(geom, lookup))),
      expected: prior === undefined ? { absent: true } : { rev: prior.rev ?? 0 },
    };
  });
}

/** Removes figures and, in the same write, frees arrow ends bound to them where they are now. */
export function canvasRemoveOps(
  ids: readonly string[],
  stored: ReadonlyMap<string, CanvasFigure>,
  figures: readonly FigureGeom[],
  lookup: BindLookup,
): CanvasOp[] {
  const removed = new Set(ids);
  const keys = new Set(ids.map((id) => targetKey({ item: id })));

  const frozen = freezeBindings(
    figures.filter((geom) => !removed.has(geom.id)),
    keys,
    lookup,
  );

  const removals: CanvasOp[] = ids.flatMap((id) => {
    const prior = stored.get(id);

    return prior === undefined ? [] : [{ op: "remove", id, expected: { rev: prior.rev ?? 0 } }];
  });

  return [...canvasPutOps(frozen, stored, lookup), ...removals];
}

function clampCut(figure: CutFigure): CutFigure {
  switch (figure.kind) {
    case "rect":
    case "ellipse":
      return {
        ...figure,
        x: frac(figure.x),
        y: frac(figure.y),
        w: fracExtent(figure.w),
        h: fracExtent(figure.h),
      };
    case "text":
      return {
        ...figure,
        x: frac(figure.x),
        y: frac(figure.y),
        ...(figure.w !== undefined && { w: fracExtent(figure.w) }),
      };
    case "arrow":
    case "line": {
      const bend = figure.bend === undefined ? {} : { bend: round(clamp(figure.bend, -2, 2), 4) };

      return figure.kind === "arrow"
        ? { ...figure, start: fracPoint(figure.start), end: fracPoint(figure.end), ...bend }
        : { ...figure, start: fracPoint(figure.start), end: fracPoint(figure.end), ...bend };
    }
  }
}

/** Frees arrow ends bound to removed figures where they show now, against the cut as it is. */
function freezeRemoved(
  kept: readonly CutFigure[],
  before: readonly CutFigure[],
  removed: ReadonlySet<string>,
  frame: FrameSpace,
): readonly CutFigure[] {
  if (removed.size === 0) return kept;
  const geoms = before.map((figure) => cutGeom(figure, frame));
  const lookup = lookupOf(figureBoxes(geoms, figureMeasure));
  const keys = new Set([...removed].map((id) => targetKey({ item: id })));

  const arrows = kept.flatMap((figure) =>
    figure.kind === "arrow" ? [cutGeom(figure, frame)] : [],
  );

  const frozen = new Map(
    freezeBindings(arrows, keys, lookup).map((geom) => [
      geom.id,
      clampCut(geomToCutFigure(geom, frame)),
    ]),
  );

  return kept.map((figure) => frozen.get(figure.id) ?? figure);
}

export interface CutChange {
  /** Figures to write: ones in the cut replace theirs in place, new ones go on top. */
  readonly figures: readonly FigureGeom[];
  /** Ids that were in the cut when the edit began; one removed since is not written back. */
  readonly existing: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
  readonly frame: FrameSpace;
  readonly lookup: BindLookup;
}

/** One cut's next figure list, applied to the figures as they are when the write happens. */
export function cutFiguresAfter(
  change: CutChange,
): (figures: readonly CutFigure[]) => readonly CutFigure[] {
  const { existing, removed, frame, lookup } = change;

  const next = new Map(
    change.figures.map((geom) => [geom.id, clampCut(geomToCutFigure(settle(geom, lookup), frame))]),
  );

  return (figures) => {
    const known = new Set(figures.map((figure) => figure.id));

    const kept = figures
      .filter((figure) => !removed.has(figure.id))
      .map((figure) => next.get(figure.id) ?? figure);

    const added = [...next.values()].filter(
      (figure) => !known.has(figure.id) && !existing.has(figure.id),
    );

    return [...freezeRemoved(kept, figures, removed, frame), ...added];
  };
}
