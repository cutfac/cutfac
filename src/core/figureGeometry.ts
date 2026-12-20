import { resolveConnector } from "./arrowGeometry.ts";
import {
  FIGURE_STROKE,
  type BindLookup,
  type FigureGeom,
  type Point,
  type Rect,
} from "./figureModel.ts";
import {
  center,
  inRect,
  outlineDistance,
  textBox,
  type Measure,
  type Silhouette,
} from "./figureOutline.ts";
import { firstEntry, segmentDistance, shaft, shaftDistance } from "./figureShaft.ts";

export { connectorBend, freezeBindings, resolveConnector } from "./arrowGeometry.ts";

export { anchorFor, bindPoint, boxBindBox, pickBindTarget, textBox } from "./figureOutline.ts";

export { angleSnap, resizeBox, scaleFigures, snapPoint, snapRect } from "./figureSnap.ts";

export function figureBounds(geom: FigureGeom, lookup: BindLookup, measure?: Measure): Rect {
  if (geom.kind === "text") return textBox(geom, measure);

  if (geom.kind === "arrow" || geom.kind === "line") return resolveConnector(geom, lookup).bounds;

  const { x, y, w, h } = geom;

  return { x, y, w, h };
}

function hitsLabel(
  geom: Exclude<FigureGeom, { kind: "text" | "line" }>,
  point: Point,
  middle: Point,
): boolean {
  if (geom.text === undefined || geom.text.length === 0) return false;

  const { id, style, text } = geom;
  const label = { id, style, text, x: 0, y: 0, kind: "text" as const };
  const auto = textBox(label);

  const { w, h } =
    geom.kind !== "arrow" && auto.w > geom.w ? textBox({ ...label, w: geom.w }) : auto;

  return inRect(point, { x: middle.x - w / 2, y: middle.y - h / 2, w, h });
}

export function hitFigure(
  geom: FigureGeom,
  point: Point,
  margin: number,
  lookup: BindLookup,
  options?: { readonly selected?: boolean; readonly measure?: Measure },
): "stroke" | "fill" | "label" | undefined {
  if (geom.kind === "text")
    return inRect(point, textBox(geom, options?.measure)) ? "label" : undefined;

  const tolerance = margin + FIGURE_STROKE[geom.style.size] / 2;

  if (geom.kind === "arrow" || geom.kind === "line") {
    const visible = resolveConnector(geom, lookup);
    const { head, middle } = visible;

    if (geom.kind === "arrow" && hitsLabel(geom, point, middle)) return "label";

    if (!inRect(point, visible.bounds, margin)) return undefined;

    if (shaftDistance(visible, point) <= tolerance) return "stroke";

    if (
      head !== undefined &&
      (segmentDistance(head.left, head.tip, point) <= tolerance ||
        segmentDistance(head.right, head.tip, point) <= tolerance)
    )
      return "stroke";

    return undefined;
  }

  if (hitsLabel(geom, point, center(geom))) return "label";

  if (!inRect(point, geom, tolerance)) return undefined;

  const distance = outlineDistance({ ...geom, outline: geom.kind }, point);

  if (Math.abs(distance) <= tolerance) return "stroke";

  if (distance < 0 && (geom.style.fill !== "none" || options?.selected === true)) return "fill";

  return undefined;
}

function overlap(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

export function figureIntersectsRect(
  geom: FigureGeom,
  rect: Rect,
  lookup: BindLookup,
  measure?: Measure,
): boolean {
  if (geom.kind === "text") return overlap(textBox(geom, measure), rect);

  const half = FIGURE_STROKE[geom.style.size] / 2;

  if (geom.kind === "arrow" || geom.kind === "line") {
    const visible = resolveConnector(geom, lookup);

    if (!overlap(visible.bounds, rect)) return false;

    const box: Silhouette = { ...rect, outline: "roundrect", radius: 0 };
    const { head } = visible;

    if (firstEntry(shaft(visible), box, half) !== undefined) return true;

    if (head === undefined) return false;

    return [head.left, head.right].some(
      (end) => firstEntry(shaft({ start: head.tip, end }), box, half) !== undefined,
    );
  }

  const c = center(geom);
  const outline = { ...geom, outline: geom.kind };

  const closest = {
    x: Math.min(rect.x + rect.w, Math.max(rect.x, c.x)),
    y: Math.min(rect.y + rect.h, Math.max(rect.y, c.y)),
  };

  if (outlineDistance(outline, closest) > half) return false;

  const farthest = {
    x: c.x > rect.x + rect.w / 2 ? rect.x : rect.x + rect.w,
    y: c.y > rect.y + rect.h / 2 ? rect.y : rect.y + rect.h,
  };

  return outlineDistance(outline, farthest) >= -half;
}
