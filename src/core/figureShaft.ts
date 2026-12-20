import type { Arc, Point, ResolvedConnector } from "./figureModel.ts";
import { center, insideOutline, type Silhouette } from "./figureOutline.ts";

type Shaft = Pick<ResolvedConnector, "start" | "end" | "arc">;

export function direction(start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);

  return length === 0 ? { x: 1, y: 0 } : { x: dx / length, y: dy / length };
}

function progress(arc: Arc, start: Point, point: Point): number {
  const from = Math.atan2(start.y - arc.cy, start.x - arc.cx);
  const to = Math.atan2(point.y - arc.cy, point.x - arc.cx);
  const angle = arc.sweep === 1 ? to - from : from - to;

  return angle < 0 ? angle + 2 * Math.PI : angle;
}

export function shaft(geom: Shaft) {
  const { start, end, arc } = geom;
  const angle = arc === undefined ? 0 : progress(arc, start, end);
  const length = arc === undefined ? Math.hypot(end.x - start.x, end.y - start.y) : arc.r * angle;
  const extrema: number[] = [];

  if (arc !== undefined) {
    const { cx, cy, r } = arc;

    for (const point of [
      { x: cx + r, y: cy },
      { x: cx, y: cy + r },
      { x: cx - r, y: cy },
      { x: cx, y: cy - r },
    ]) {
      const t = progress(arc, start, point) / angle;

      if (t > 0 && t < 1) extrema.push(t);
    }

    extrema.sort((a, b) => a - b);
  }

  function at(t: number): Point {
    if (t === 0) return start;

    if (t === 1) return end;

    if (arc === undefined) {
      return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
    }

    // Rotate relative to the start, not the distant center of a shallow arc.
    const turn = angle * t * (arc.sweep === 1 ? 1 : -1);
    const sin = Math.sin(turn);
    const cosMinusOne = -2 * Math.sin(turn / 2) ** 2;
    const dx = start.x - arc.cx;
    const dy = start.y - arc.cy;

    return { x: start.x + dx * cosMinusOne - dy * sin, y: start.y + dy * cosMinusOne + dx * sin };
  }

  return { at, length, angle, extrema, arc };
}

function clampBetween(value: number, a: number, b: number): number {
  return Math.max(Math.min(a, b), Math.min(value, Math.max(a, b)));
}

/** Search from the opposite end. A long arc may enter and leave a target more than once. */
export function firstEntry(
  path: ReturnType<typeof shaft>,
  box: Silhouette,
  gap: number,
  reverse = false,
): number | undefined {
  const c = center(box);
  let subdivisions = 0;

  function visit(lo: number, a: Point, hi: number, b: Point): number | undefined {
    const closest = { x: clampBetween(c.x, a.x, b.x), y: clampBetween(c.y, a.y, b.y) };

    // Between cardinal extrema both coordinates are monotone: reject the entire
    // subarc when even the closest point in its bounding box misses the outline.
    if (!insideOutline(box, closest, gap)) return undefined;

    // Nearly concentric arcs can share millions of tiny bounding boxes without
    // crossing. After a bounded search, only bisect intervals bracketing a hit.
    subdivisions++;

    if (subdivisions > 256 && !insideOutline(box, b, gap)) return undefined;

    if (Math.abs(hi - lo) * path.length < 1e-7) return hi;

    const t = (lo + hi) / 2;
    const p = path.at(t);

    return visit(lo, a, t, p) ?? visit(t, p, hi, b);
  }

  let t = reverse ? 1 : 0;
  let p = path.at(t);

  if (insideOutline(box, p, gap)) return t;

  if (path.arc === undefined) {
    const end = path.at(1 - t);
    const dx = Math.abs(p.x - c.x) - box.w / 2 - gap;
    const dy = Math.abs(p.y - c.y) - box.h / 2 - gap;

    const entry = Math.max(
      dx <= 0 ? 0 : dx / Math.abs(end.x - p.x),
      dy <= 0 ? 0 : dy / Math.abs(end.y - p.y),
    );

    if (entry > 1) return undefined;

    const at = reverse ? 1 - entry : entry;

    if (insideOutline(box, path.at(at), gap)) return at;
  }

  const stops = reverse ? path.extrema.toReversed() : [...path.extrema];

  stops.push(reverse ? 0 : 1);

  for (const stop of stops) {
    const next = path.at(stop);
    const hit = visit(t, p, stop, next);

    if (hit !== undefined) return hit;

    t = stop;
    p = next;
  }

  return undefined;
}

export function segmentDistance(start: Point, end: Point, point: Point): number {
  const x = end.x - start.x;
  const y = end.y - start.y;
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const squared = x * x + y * y;
  const t = squared === 0 ? 0 : Math.min(1, Math.max(0, (dx * x + dy * y) / squared));

  return Math.hypot(dx - t * x, dy - t * y);
}

export function shaftDistance({ start, end, arc }: Shaft, point: Point): number {
  if (arc === undefined) return segmentDistance(start, end, point);

  if (progress(arc, start, point) <= progress(arc, start, end)) {
    return Math.abs(Math.hypot(point.x - arc.cx, point.y - arc.cy) - arc.r);
  }

  return Math.min(
    Math.hypot(start.x - point.x, start.y - point.y),
    Math.hypot(end.x - point.x, end.y - point.y),
  );
}
