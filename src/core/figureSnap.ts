import type { FigureGeom, GeomTerminal, Guide, Point, Rect } from "./figureModel.ts";

type Axis = Guide["axis"];

interface SnappedRect {
  readonly dx: number;
  readonly dy: number;
  readonly guides: readonly Guide[];
}

interface SnappedPoint {
  readonly point: Point;
  readonly guides: readonly Guide[];
}

function candidates(rect: Rect, axis: Axis): number[] {
  const origin = rect[axis];
  const size = axis === "x" ? rect.w : rect.h;

  return size === 0 ? [origin] : [origin, origin + size / 2, origin + size];
}

function closest(axis: Axis, moving: Rect, others: readonly Rect[], threshold: number) {
  const sources = candidates(moving, axis);
  let best: { delta: number; at: number; rect: Rect } | undefined;

  for (const rect of others) {
    for (const at of candidates(rect, axis)) {
      for (const source of sources) {
        const delta = at - source;

        if (
          Math.abs(delta) <= threshold &&
          (best === undefined || Math.abs(delta) < Math.abs(best.delta))
        ) {
          best = { delta, at, rect };
        }
      }
    }
  }

  return best;
}

export function snapRect(moving: Rect, others: readonly Rect[], threshold: number): SnappedRect {
  const x = closest("x", moving, others, threshold);
  const y = closest("y", moving, others, threshold);
  const dx = x?.delta ?? 0;
  const dy = y?.delta ?? 0;
  const guides: Guide[] = [];

  if (x !== undefined) {
    guides.push({
      axis: "x",
      at: x.at,
      from: Math.min(moving.y + dy, x.rect.y),
      to: Math.max(moving.y + dy + moving.h, x.rect.y + x.rect.h),
    });
  }

  if (y !== undefined) {
    guides.push({
      axis: "y",
      at: y.at,
      from: Math.min(moving.x + dx, y.rect.x),
      to: Math.max(moving.x + dx + moving.w, y.rect.x + y.rect.w),
    });
  }

  return { dx, dy, guides };
}

export function snapPoint(point: Point, others: readonly Rect[], threshold: number): SnappedPoint {
  const { dx, dy, guides } = snapRect({ ...point, w: 0, h: 0 }, others, threshold);

  return { point: { x: point.x + dx, y: point.y + dy }, guides };
}

export function angleSnap(from: Point, to: Point, stepDegrees: number): Point {
  if (stepDegrees <= 0) return to;

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const step = (stepDegrees * Math.PI) / 180;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;

  return { x: from.x + length * Math.cos(angle), y: from.y + length * Math.sin(angle) };
}

type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

function edge(size: number, direction: number, signed: number, next: number): number {
  if (direction === 0) return (size - next) / 2;

  const fixed = direction === 1 ? 0 : size;
  const flipped = signed < 0 ? -direction : direction;

  return flipped < 0 ? fixed - next : fixed;
}

export function resizeBox(
  start: Rect,
  handle: Handle,
  delta: Point,
  options: { readonly keepAspect: boolean; readonly fromCenter: boolean; readonly min?: number },
): Rect {
  const x = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
  const y = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
  const factor = options.fromCenter ? 2 : 1;
  const width = start.w + x * delta.x * factor;
  const height = start.h + y * delta.y * factor;
  const min = options.min ?? 1;
  let w = x === 0 ? start.w : Math.max(min, Math.abs(width));
  let h = y === 0 ? start.h : Math.max(min, Math.abs(height));

  if (options.keepAspect && start.w > 0 && start.h > 0) {
    const scale = Math.max(
      x === 0 ? 0 : w / start.w,
      y === 0 ? 0 : h / start.h,
      min / Math.min(start.w, start.h),
    );

    w = start.w * scale;
    h = start.h * scale;
  }

  return {
    x: start.x + edge(start.w, options.fromCenter ? 0 : x, width, w),
    y: start.y + edge(start.h, options.fromCenter ? 0 : y, height, h),
    w,
    h,
  };
}

export function scaleFigures(
  figures: readonly FigureGeom[],
  from: Rect,
  to: Rect,
): readonly FigureGeom[] {
  const sx = from.w === 0 ? 1 : to.w / from.w;
  const sy = from.h === 0 ? 1 : to.h / from.h;

  const scale = (p: Point) => ({ x: to.x + (p.x - from.x) * sx, y: to.y + (p.y - from.y) * sy });

  const terminal = (end: GeomTerminal) =>
    end.bind === undefined ? { point: scale(end.point) } : end;

  return figures.map((geom) => {
    if (geom.kind === "arrow" || geom.kind === "line") {
      return { ...geom, start: terminal(geom.start), end: terminal(geom.end) };
    }

    if (geom.kind === "text") {
      const moved = { ...geom, ...scale(geom) };

      return geom.w === undefined ? moved : { ...moved, w: geom.w * sx };
    }

    return { ...geom, ...scale(geom), w: geom.w * sx, h: geom.h * sy };
  });
}
