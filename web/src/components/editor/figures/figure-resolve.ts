import type { CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import type { CutFigure } from "../../../../../src/core/cutFigure.ts";
import { canvasFigureToGeom, cutFigureToGeom } from "../../../../../src/core/figureAdapt.ts";
import { boxBindBox, resolveConnector } from "../../../../../src/core/figureGeometry.ts";
import {
  targetKey,
  type BindBox,
  type BindLookup,
  type ConnectorGeom,
  type FigureGeom,
  type FrameSpace,
  type ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import type { Measure } from "../../../../../src/core/figureOutline.ts";
import type { Overlay } from "./figure-engine.ts";

const canvasGeoms = new WeakMap<CanvasFigure, FigureGeom>();

export function canvasGeom(item: CanvasFigure): FigureGeom {
  const known = canvasGeoms.get(item);

  if (known !== undefined) return known;
  const geom = canvasFigureToGeom(item);
  canvasGeoms.set(item, geom);

  return geom;
}

const cutGeoms = new WeakMap<
  CutFigure,
  { readonly frame: FrameSpace; readonly geom: FigureGeom }
>();

export function cutGeom(figure: CutFigure, frame: FrameSpace): FigureGeom {
  const known = cutGeoms.get(figure);

  if (
    known !== undefined &&
    known.frame.width === frame.width &&
    known.frame.height === frame.height
  )
    return known.geom;

  const geom = cutFigureToGeom(figure, frame);
  cutGeoms.set(figure, { frame, geom });

  return geom;
}

export const cutFrame = (ratio: number): FrameSpace => ({
  width: 240,
  height: 240 / (ratio > 0 && Number.isFinite(ratio) ? ratio : 15 / 8),
});

/** Stored figures with in-flight writes and the live preview laid over them, in paint order. */
export function layered(stored: readonly FigureGeom[], overlays: readonly Overlay[]): FigureGeom[] {
  if (overlays.length === 0) return [...stored];
  const replaced = new Map<string, FigureGeom>();
  const removed = new Set(overlays.flatMap((entry) => entry.removed));

  for (const entry of overlays) for (const geom of entry.figures) replaced.set(geom.id, geom);

  const result = stored.map((geom) => replaced.get(geom.id) ?? geom);
  const known = new Set(stored.map((geom) => geom.id));

  for (const geom of replaced.values()) if (!known.has(geom.id)) result.push(geom);

  return removed.size === 0 ? result : result.filter((geom) => !removed.has(geom.id));
}

export function targetMapOf(boxes: readonly BindBox[]): ReadonlyMap<string, BindBox> {
  return new Map(boxes.map((box) => [targetKey(box.target), box]));
}

export function composeLookup(
  targets: ReadonlyMap<string, BindBox>,
  figures: ReadonlyMap<string, BindBox>,
  overrides?: ReadonlyMap<string, BindBox> | undefined,
): BindLookup {
  return (target) => {
    const key = targetKey(target);

    return figures.get(key) ?? overrides?.get(key) ?? targets.get(key);
  };
}

export function lookupOf(boxes: readonly BindBox[]): BindLookup {
  const map = new Map(boxes.map((box) => [targetKey(box.target), box]));

  return (target) => map.get(targetKey(target));
}

export function figureBoxes(figures: readonly FigureGeom[], measure?: Measure): BindBox[] {
  return figures.flatMap((geom) =>
    geom.kind === "arrow" || geom.kind === "line" ? [] : [boxBindBox(geom, measure)],
  );
}

const sameBox = (a: BindBox | undefined, b: BindBox | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    a.outline === b.outline &&
    a.radius === b.radius &&
    a.stroke === b.stroke);

interface Resolved {
  readonly start: BindBox | undefined;
  readonly end: BindBox | undefined;
  readonly value: ResolvedConnector;
}

const resolved = new WeakMap<ConnectorGeom, Resolved>();

/** Re-resolves a connector only when it or one of its targets changed. */
export function resolvedConnector(geom: ConnectorGeom, lookup: BindLookup): ResolvedConnector {
  const start = geom.start.bind === undefined ? undefined : lookup(geom.start.bind.target);
  const end = geom.end.bind === undefined ? undefined : lookup(geom.end.bind.target);
  const known = resolved.get(geom);

  if (known !== undefined && sameBox(known.start, start) && sameBox(known.end, end))
    return known.value;

  const value = resolveConnector(geom, lookup);
  resolved.set(geom, { start, end, value });

  return value;
}

export function boundTargets(figures: readonly CanvasFigure[]) {
  const keys = new Set<string>();

  for (const item of figures) {
    const figure = canvasGeom(item);

    if (figure.kind !== "arrow") continue;

    for (const { bind } of [figure.start, figure.end]) {
      if (bind) keys.add(targetKey(bind.target));
    }
  }

  return keys;
}
