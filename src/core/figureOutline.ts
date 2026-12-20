import {
  FIGURE_FONT,
  FIGURE_STROKE,
  targetKey,
  type BindBox,
  type BoxKind,
  type FigureGeom,
  type Point,
  type Rect,
} from "./figureModel.ts";

type TextGeom = Extract<FigureGeom, { kind: "text" }>;

export type Measure = (geom: TextGeom) => { w: number; h: number };

const wide =
  /[\p{Script=Han}\p{Script=Hangul}\u3000-\u30ff\u31f0-\u31ff\uff01-\uff60\uffe0-\uffe6]/u;

export function textBox(geom: TextGeom, measure?: Measure): Rect {
  const { x, y } = geom;

  if (measure !== undefined) return { x, y, ...measure(geom) };

  const font = FIGURE_FONT[geom.style.size];
  const limit = geom.w === undefined ? Infinity : geom.w / font;
  let widest = 0.6;
  let width = 0;
  let count = 1;

  for (const glyph of geom.text) {
    const em = wide.test(glyph) ? 1 : 0.6;

    if (glyph === "\n" || (width > 0 && width + em > limit + 1e-9)) {
      count++;
      width = 0;
    }

    if (glyph === "\n") continue;
    width += em;
    widest = Math.max(widest, width);
  }

  return { x, y, w: geom.w ?? widest * font, h: count * 1.3 * font };
}

export function boxBindBox(
  geom: Extract<FigureGeom, { kind: BoxKind | "text" }>,
  measure?: Measure,
): BindBox {
  const target = { item: geom.id };

  if (geom.kind === "text") {
    return { ...textBox(geom, measure), outline: "rect", stroke: 0, target };
  }

  const { x, y, w, h } = geom;

  return { x, y, w, h, target, outline: geom.kind, stroke: FIGURE_STROKE[geom.style.size] };
}

export function anchorFor(box: BindBox, point: Point): Point {
  return {
    x: box.w === 0 ? 0.5 : Math.min(1, Math.max(0, (point.x - box.x) / box.w)),
    y: box.h === 0 ? 0.5 : Math.min(1, Math.max(0, (point.y - box.y) / box.h)),
  };
}

export function bindPoint(box: BindBox, anchor: Point | undefined): Point {
  return { x: box.x + (anchor?.x ?? 0.5) * box.w, y: box.y + (anchor?.y ?? 0.5) * box.h };
}

export function center(rect: Rect): Point {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

export function inRect(point: Point, rect: Rect, margin = 0): boolean {
  return (
    point.x >= rect.x - margin &&
    point.x <= rect.x + rect.w + margin &&
    point.y >= rect.y - margin &&
    point.y <= rect.y + rect.h + margin
  );
}

export type Silhouette = Pick<BindBox, keyof Rect | "outline" | "radius">;

function corner(box: Silhouette): number {
  return box.outline === "roundrect" ? Math.min(box.radius ?? 0, box.w / 2, box.h / 2) : 0;
}

function rectDistance(x: number, y: number, radius: number): number {
  const dx = x + radius;
  const dy = y + radius;

  return Math.hypot(Math.max(0, dx), Math.max(0, dy)) + Math.min(0, Math.max(dx, dy)) - radius;
}

function ellipseDistance(x: number, y: number, a: number, b: number): number {
  if (a === 0 || b === 0) return Math.hypot(Math.max(0, x - a), Math.max(0, y - b));

  if (a === b) return Math.hypot(x, y) - a;

  let lo = 0;
  let hi = Math.PI / 2;

  // Reflect into one quadrant. The squared distance derivative divided by
  // sin(t) cos(t) is monotone, even for a point inside a very flat ellipse.
  for (let i = 0; i < 32; i++) {
    const t = (lo + hi) / 2;
    const slope = (a * x) / Math.cos(t) - (b * y) / Math.sin(t) + b * b - a * a;

    if (slope < 0) lo = t;
    else hi = t;
  }

  const angle = (lo + hi) / 2;
  const distance = Math.hypot(a * Math.cos(angle) - x, b * Math.sin(angle) - y);

  return (x / a) ** 2 + (y / b) ** 2 < 1 ? -distance : distance;
}

export function outlineDistance(box: Silhouette, point: Point): number {
  const a = box.w / 2;
  const b = box.h / 2;
  const dx = Math.abs(point.x - box.x - a);
  const dy = Math.abs(point.y - box.y - b);

  return box.outline === "ellipse"
    ? ellipseDistance(dx, dy, a, b)
    : rectDistance(dx - a, dy - b, corner(box));
}

export function insideOutline(box: Silhouette, point: Point, gap: number): boolean {
  const a = box.w / 2 + gap;
  const b = box.h / 2 + gap;
  const dx = Math.abs(point.x - (box.x + box.w / 2));
  const dy = Math.abs(point.y - (box.y + box.h / 2));

  if (dx > a || dy > b) return false;

  if (box.outline === "rect" || a === 0 || b === 0) return true;

  if (box.outline === "ellipse") return (dx / a) ** 2 + (dy / b) ** 2 <= 1;

  return rectDistance(dx - a, dy - b, corner(box) + gap) <= 0;
}

function halfWidth(box: BindBox, y: number): number {
  const a = box.w / 2;
  const b = box.h / 2;
  const dy = Math.abs(y - box.y - b);

  if (box.outline === "ellipse" && b > 0) return a * Math.sqrt(Math.max(0, 1 - (dy / b) ** 2));

  const r = corner(box);

  return a - r + Math.sqrt(Math.max(0, r * r - Math.max(0, dy - b + r) ** 2));
}

export function outlinesOverlap(a: BindBox, b: BindBox): boolean {
  let top = Math.max(a.y, b.y);
  let bottom = Math.min(a.y + a.h, b.y + b.h);
  const dx = Math.abs(center(a).x - center(b).x);

  if (bottom < top || dx > (a.w + b.w) / 2) return false;

  if (a.outline === "rect" && b.outline === "rect") return true;

  // Horizontal overlap of convex, symmetric outlines is concave in y.
  const overlap = (y: number) => halfWidth(a, y) + halfWidth(b, y) - dx;

  for (let i = 0; i < 32; i++) {
    const step = (bottom - top) / 3;
    const left = overlap(top + step);
    const right = overlap(bottom - step);

    if (left >= 0 || right >= 0) return true;

    if (left > right) bottom -= step;
    else top += step;
  }

  return false;
}

export function pickBindTarget(
  point: Point,
  boxes: readonly BindBox[],
  options: { readonly margin: number; readonly exclude?: ReadonlySet<string> },
): BindBox | undefined {
  let best: BindBox | undefined;
  let nearest = options.margin;
  let area = Infinity;

  for (const box of boxes) {
    if (!inRect(point, box, options.margin) || options.exclude?.has(targetKey(box.target)) === true)
      continue;

    if (insideOutline(box, point, 0)) {
      if (box.w * box.h <= area) {
        area = box.w * box.h;
        best = box;
      }
    } else if (area === Infinity) {
      const distance = outlineDistance(box, point);

      if (distance <= nearest) {
        nearest = distance;
        best = box;
      }
    }
  }

  return best;
}
