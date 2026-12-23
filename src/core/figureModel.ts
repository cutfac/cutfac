import { Schema } from "effect";

export const ArrowMotion = Schema.Literals(["camera", "subject", "entrance"]);

export type ArrowMotion = typeof ArrowMotion.Type;

export const FigureColor = Schema.Literals([
  "ink",
  "grey",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "violet",
]);

export type FigureColor = typeof FigureColor.Type;

export const FigureSize = Schema.Literals(["s", "m", "l", "xl"]);

export type FigureSize = typeof FigureSize.Type;

export const FigureFill = Schema.Literals(["none", "semi", "solid"]);

export type FigureFill = typeof FigureFill.Type;

export const FIGURE_STROKE: Readonly<Record<FigureSize, number>> = { s: 1.5, m: 2.5, l: 4, xl: 7 };

export const FIGURE_FONT: Readonly<Record<FigureSize, number>> = { s: 14, m: 18, l: 26, xl: 36 };

export interface FigureStyle {
  readonly color: FigureColor;
  readonly size: FigureSize;
  readonly fill: FigureFill;
}

export const DEFAULT_FIGURE_STYLE: FigureStyle = { color: "ink", size: "m", fill: "none" };

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type GeomTarget = { readonly item: string } | { readonly row: string; readonly cut: string };

export interface GeomBinding {
  readonly target: GeomTarget;
  readonly anchor?: Point;
  readonly exact?: boolean;
}

export interface GeomTerminal {
  readonly point: Point;
  readonly bind?: GeomBinding;
}

export type BoxKind = "rect" | "ellipse";

export type FigureGeom =
  | {
      readonly id: string;
      readonly kind: BoxKind;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly style: FigureStyle;
      readonly text?: string;
    }
  | {
      readonly id: string;
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly w?: number;
      readonly text: string;
      readonly style: FigureStyle;
    }
  | {
      readonly id: string;
      readonly kind: "arrow";
      readonly start: GeomTerminal;
      readonly end: GeomTerminal;
      readonly bend: number;
      readonly style: FigureStyle;
      readonly text?: string;
      readonly motion?: ArrowMotion;
    }
  | {
      readonly id: string;
      readonly kind: "line";
      readonly start: GeomTerminal;
      readonly end: GeomTerminal;
      readonly bend: number;
      readonly style: FigureStyle;
    };

export type ConnectorGeom = Extract<FigureGeom, { readonly kind: "arrow" | "line" }>;

/** In-cut space: reference width 240 units, height 240 / frame ratio. */
export const CUT_FRAME_WIDTH = 240;

export interface FrameSpace {
  readonly width: number;
  readonly height: number;
}

export type Outline = "rect" | "roundrect" | "ellipse";

export interface BindBox extends Rect {
  readonly target: GeomTarget;
  readonly outline: Outline;
  readonly radius?: number;
  readonly stroke?: number;
}

export type BindLookup = (target: GeomTarget) => BindBox | undefined;

export interface Arc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly sweep: 0 | 1;
  readonly large: 0 | 1;
}

export interface ResolvedConnector {
  readonly start: Point;
  readonly end: Point;
  readonly arc?: Arc;
  readonly path: string;
  readonly head?: { readonly left: Point; readonly tip: Point; readonly right: Point };
  readonly middle: Point;
  readonly bounds: Rect;
}

export interface Guide {
  readonly axis: "x" | "y";
  readonly at: number;
  readonly from: number;
  readonly to: number;
}

export const targetKey = (target: GeomTarget): string =>
  "item" in target ? `item:${target.item}` : `cut:${target.row}:${target.cut}`;
