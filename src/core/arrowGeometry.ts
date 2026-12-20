import {
  FIGURE_STROKE,
  targetKey,
  type Arc,
  type BindLookup,
  type ConnectorGeom,
  type FigureGeom,
  type GeomTerminal,
  type Point,
  type Rect,
  type ResolvedConnector,
} from "./figureModel.ts";
import { bindPoint, insideOutline, outlinesOverlap } from "./figureOutline.ts";
import { direction, firstEntry, shaft } from "./figureShaft.ts";

const MIN_SHAFT = 10;

export function connectorBend(start: Point, end: Point, handle: Point): number {
  const { x, y } = direction(start, end);

  return (handle.x - (start.x + end.x) / 2) * y - (handle.y - (start.y + end.y) / 2) * x;
}

function bentShaft(start: Point, end: Point, bend: number) {
  const chord = Math.hypot(end.x - start.x, end.y - start.y);

  if (Math.abs(bend) < 4 || chord === 0) return shaft({ start, end });

  const unit = direction(start, end);
  const r = Math.abs(bend) / 2 + (chord * chord) / (8 * Math.abs(bend));
  const offset = bend - Math.sign(bend) * r;

  return shaft({
    start,
    end,
    arc: {
      cx: (start.x + end.x) / 2 + offset * unit.y,
      cy: (start.y + end.y) / 2 - offset * unit.x,
      r,
      sweep: bend > 0 ? 1 : 0,
      large: Math.abs(bend) > chord / 2 ? 1 : 0,
    },
  });
}

function arrowHead(start: Point, tip: Point, arc: Arc | undefined, length: number, stroke: number) {
  const sign = arc?.sweep === 1 ? 1 : -1;

  const unit =
    arc === undefined
      ? direction(start, tip)
      : { x: (sign * (arc.cy - tip.y)) / arc.r, y: (sign * (tip.x - arc.cx)) / arc.r };

  const size = Math.min(5 * stroke, Math.max(2 * stroke, length / 5));
  const angle = (28 * Math.PI) / 180;
  const spread = Math.sin(angle) * size;
  const x = tip.x - unit.x * Math.cos(angle) * size;
  const y = tip.y - unit.y * Math.cos(angle) * size;

  return {
    left: { x: x + unit.y * spread, y: y - unit.x * spread },
    tip,
    right: { x: x - unit.y * spread, y: y + unit.x * spread },
  };
}

function boundsOf(points: readonly Point[], stroke: number): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);

  return {
    x: x - stroke / 2,
    y: y - stroke / 2,
    w: Math.max(...xs) - x + stroke,
    h: Math.max(...ys) - y + stroke,
  };
}

function render(
  geom: ConnectorGeom,
  curve: ReturnType<typeof shaft>,
  from = 0,
  to = 1,
): ResolvedConnector {
  const start = curve.at(from);
  const end = curve.at(to);
  const middle = curve.at((from + to) / 2);
  const stroke = FIGURE_STROKE[geom.style.size];
  const large = curve.angle * (to - from) > Math.PI;

  const arc: Arc | undefined =
    curve.arc === undefined ? undefined : { ...curve.arc, large: large ? 1 : 0 };

  const command = arc === undefined ? "L" : `A ${arc.r} ${arc.r} 0 ${arc.large} ${arc.sweep}`;
  const path = `M ${start.x} ${start.y} ${command} ${end.x} ${end.y}`;
  const points = [start, end];

  for (const t of curve.extrema) {
    if (t > from && t < to) points.push(curve.at(t));
  }

  const head =
    geom.kind === "arrow"
      ? arrowHead(start, end, arc, curve.length * (to - from), stroke)
      : undefined;

  if (head !== undefined) points.push(head.left, head.right);

  const base = { start, end, middle, path, bounds: boundsOf(points, stroke) };
  const result = arc === undefined ? base : { ...base, arc };

  return head === undefined ? result : { ...result, head };
}

function aim(terminal: GeomTerminal, lookup: BindLookup, gap?: number) {
  const box = terminal.bind === undefined ? undefined : lookup(terminal.bind.target);

  return {
    box,
    point: box === undefined ? terminal.point : bindPoint(box, terminal.bind?.anchor),
    exact: terminal.bind?.exact === true,
    gap: gap ?? 5 + (box?.stroke ?? 1) / 2,
  };
}

export function resolveConnector(
  geom: ConnectorGeom,
  lookup: BindLookup,
  options?: { readonly gap?: number },
): ResolvedConnector {
  const a = aim(geom.start, lookup, options?.gap);
  const b = aim(geom.end, lookup, options?.gap);

  function stub(origin = a.point): ResolvedConnector {
    const unit = direction(a.point, b.point);
    const dx = unit.x * MIN_SHAFT;
    const dy = unit.y * MIN_SHAFT;

    const segment =
      a.box !== undefined && b.box === undefined
        ? { start: { x: b.point.x - dx, y: b.point.y - dy }, end: b.point }
        : { start: origin, end: { x: origin.x + dx, y: origin.y + dy } };

    return render(geom, shaft(segment));
  }

  if (
    (a.point.x === b.point.x && a.point.y === b.point.y) ||
    (a.box !== undefined &&
      b.box !== undefined &&
      (targetKey(a.box.target) === targetKey(b.box.target) || outlinesOverlap(a.box, b.box))) ||
    (a.box !== undefined && insideOutline(a.box, b.point, a.exact ? 0 : a.gap)) ||
    (b.box !== undefined && insideOutline(b.box, a.point, b.exact ? 0 : b.gap))
  )
    return stub();

  const curve = bentShaft(a.point, b.point, geom.bend);
  const from = a.box === undefined || a.exact ? 0 : firstEntry(curve, a.box, a.gap, true);
  const to = b.box === undefined || b.exact ? 1 : firstEntry(curve, b.box, b.gap);

  if (from === undefined || to === undefined) return stub();

  if ((to - from) * curve.length < MIN_SHAFT) return stub(curve.at(from));

  return render(geom, curve, from, to);
}

export function freezeBindings(
  figures: readonly FigureGeom[],
  removed: ReadonlySet<string>,
  lookup: BindLookup,
): readonly FigureGeom[] {
  const changed: FigureGeom[] = [];

  for (const geom of figures) {
    if (geom.kind !== "arrow") continue;

    const { start, end } = geom;
    const freezeStart = start.bind !== undefined && removed.has(targetKey(start.bind.target));
    const freezeEnd = end.bind !== undefined && removed.has(targetKey(end.bind.target));

    if (!freezeStart && !freezeEnd) continue;

    const visible = resolveConnector(geom, lookup);

    changed.push({
      ...geom,
      start: freezeStart ? { point: visible.start } : start,
      end: freezeEnd ? { point: visible.end } : end,
    });
  }

  return changed;
}
