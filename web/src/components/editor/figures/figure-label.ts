import type {
  FigureGeom,
  Point,
  Rect,
  ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import { layoutText, minTextWidth } from "./figure-text.ts";

const LABEL_PAD = 6;

const ARROW_LABEL_WRAP = 320;

export interface LabelLayout extends Rect {
  readonly center: Point;
  readonly lines: readonly string[];
  /** Width the label wraps at; undefined grows with the text. */
  readonly wrap: number | undefined;
}

type Labelled = Extract<FigureGeom, { kind: "rect" | "ellipse" | "arrow" }>;

export const hasLabel = (geom: FigureGeom): geom is Labelled =>
  geom.kind === "rect" || geom.kind === "ellipse" || geom.kind === "arrow";

export function labelWrap(geom: Labelled, text: string): number | undefined {
  if (geom.kind === "arrow")
    return layoutText(text, geom.style.size).widest > ARROW_LABEL_WRAP
      ? ARROW_LABEL_WRAP
      : undefined;

  const inner = geom.kind === "ellipse" ? geom.w * 0.7 : geom.w;

  return Math.max(minTextWidth(geom.style.size, text), inner - 2 * LABEL_PAD);
}

export function labelCenter(geom: Labelled, resolved: ResolvedConnector | undefined): Point {
  if (geom.kind === "arrow") return resolved?.middle ?? geom.start.point;

  return { x: geom.x + geom.w / 2, y: geom.y + geom.h / 2 };
}

export function labelLayout(
  geom: Labelled,
  resolved: ResolvedConnector | undefined,
  text = geom.text ?? "",
): LabelLayout {
  const wrap = labelWrap(geom, text);
  const layout = layoutText(text, geom.style.size, wrap);
  const center = labelCenter(geom, resolved);
  const w = Math.min(layout.widest, wrap ?? layout.widest);

  return {
    center,
    lines: layout.lines,
    wrap,
    x: center.x - w / 2,
    y: center.y - layout.h / 2,
    w,
    h: layout.h,
  };
}
