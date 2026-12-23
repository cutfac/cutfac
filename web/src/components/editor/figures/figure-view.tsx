import { createContext, memo, use, type ReactNode, type SVGAttributes } from "react";

import {
  FIGURE_FONT,
  FIGURE_STROKE,
  type BoxKind,
  type FigureColor,
  type FigureGeom,
  type FigureSize,
  type FrameSpace,
  type ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import { ArrowMotionBadge, FigureMotionLabels } from "./arrow-motion-badge.tsx";
import { hasLabel, labelLayout } from "./figure-label.ts";
import {
  figureFill,
  figureHalo,
  figureStroke,
  type FigureHalo,
  type InkSpace,
} from "./figure-palette.ts";
import { LINE_HEIGHT, layoutText } from "./figure-text.ts";

export { FigureMotionLabels };

type BoxGeom = Extract<FigureGeom, { kind: "rect" | "ellipse" }>;

type TextGeom = Extract<FigureGeom, { kind: "text" }>;

type ConnectorGeom = Extract<FigureGeom, { kind: "arrow" | "line" }>;

/** Presentation attributes shared by the outline elements a figure is drawn and hit with. */
export type OutlineAttributes = Pick<
  SVGAttributes<SVGElement>,
  | "fill"
  | "stroke"
  | "strokeWidth"
  | "strokeLinecap"
  | "strokeLinejoin"
  | "pointerEvents"
  | "className"
  | "opacity"
>;

export interface FigurePaint<G extends FigureGeom = FigureGeom> {
  readonly geom: G;
  readonly resolved: ResolvedConnector | undefined;
  /** Painted behind arrow labels so the shaft doesn't cross the letters. */
  readonly halo: string;
  /** Leaves the text out while the inline editor shows it. */
  readonly hideText: boolean;
  readonly space: InkSpace;
  /** Cut frame the badge must stay inside; undefined on the open canvas. */
  readonly frame: FrameSpace | undefined;
  /** Screen pixels per space unit, so a badge scales its handle clearance with zoom. */
  readonly scale?: number;
}

/** The space the figures below draw in; a cut draws its ink for the picture under it. */
export const FigureInkSpace = createContext<InkSpace>("canvas");

/** The frame a cut draws inside, so a badge can stay within it; undefined on the open canvas. */
export const FigureFrameBounds = createContext<FrameSpace | undefined>(undefined);

/** Width of an arrow label's backing, per unit of font size. */
const LABEL_BACKING = 0.4;

type TextPaint = Pick<
  SVGAttributes<SVGTextElement>,
  "fill" | "stroke" | "strokeWidth" | "strokeLinejoin" | "paintOrder" | "opacity"
>;

interface Lines {
  readonly lines: readonly string[];
  readonly x: number;
  readonly top: number;
  readonly size: FigureSize;
  readonly anchor: "start" | "middle";
}

function TextLines({ lines, x, top, size, anchor, paint }: Lines & { paint: TextPaint }) {
  const font = FIGURE_FONT[size];

  return (
    <text
      x={x}
      y={top}
      fontSize={font}
      textAnchor={anchor}
      dominantBaseline="central"
      className="font-sans whitespace-pre"
      {...paint}
    >
      {lines.map((line, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- lines repeat and have no identity
        <tspan key={index} x={x} y={top + font * LINE_HEIGHT * (index + 0.5)}>
          {line === "" ? " " : line}
        </tspan>
      ))}
    </text>
  );
}

interface Ink {
  readonly color: FigureColor;
  readonly space: InkSpace;
  /** Painted behind the letters, such as an arrow's shaft hidden behind its label. */
  readonly backing?: string;
}

function InkText({ color, space, backing, ...lines }: Lines & Ink) {
  const fill = figureStroke(color, space);
  const halo = figureHalo(color, space);
  const width = backing === undefined ? undefined : FIGURE_FONT[lines.size] * LABEL_BACKING;

  if (halo === undefined)
    return (
      <TextLines
        {...lines}
        paint={
          width === undefined
            ? { fill }
            : {
                fill,
                stroke: backing,
                strokeWidth: width,
                strokeLinejoin: "round",
                paintOrder: "stroke",
              }
        }
      />
    );

  return (
    <>
      <TextLines
        {...lines}
        paint={{
          fill: halo.color,
          stroke: halo.color,
          strokeWidth: width ?? halo.spread * 2,
          strokeLinejoin: "round",
          opacity: halo.opacity,
        }}
      />
      <TextLines {...lines} paint={{ fill }} />
    </>
  );
}

function label(paint: FigurePaint, backing?: string): ReactNode {
  const { geom, resolved, hideText, space } = paint;

  if (hideText || !hasLabel(geom) || geom.text === undefined || geom.text === "") return null;
  const layout = labelLayout(geom, resolved);

  return (
    <InkText
      lines={layout.lines}
      x={layout.center.x}
      top={layout.y}
      size={geom.style.size}
      anchor="middle"
      color={geom.style.color}
      space={space}
      {...(backing !== undefined && { backing })}
    />
  );
}

/** The halo under a stroke: the same outline, wider and behind it. */
const underlay = (halo: FigureHalo, width: number): OutlineAttributes => ({
  fill: "none",
  stroke: halo.color,
  strokeWidth: width + halo.spread * 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  opacity: halo.opacity,
});

export function boxOutline(geom: BoxGeom, attributes: OutlineAttributes): ReactNode {
  if (geom.kind === "ellipse")
    return (
      <ellipse
        cx={geom.x + geom.w / 2}
        cy={geom.y + geom.h / 2}
        rx={geom.w / 2}
        ry={geom.h / 2}
        {...attributes}
      />
    );

  const radius = Math.min(4, geom.w / 2, geom.h / 2);

  return <rect x={geom.x} y={geom.y} width={geom.w} height={geom.h} rx={radius} {...attributes} />;
}

function paintBox(paint: FigurePaint<BoxGeom>): ReactNode {
  const { geom, space } = paint;
  const { color, fill, size } = geom.style;
  const halo = figureHalo(color, space);

  return (
    <>
      {halo !== undefined && boxOutline(geom, underlay(halo, FIGURE_STROKE[size]))}
      {boxOutline(geom, {
        fill: figureFill(color, fill, space),
        stroke: figureStroke(color, space),
        strokeWidth: FIGURE_STROKE[size],
        strokeLinejoin: "round",
      })}
      {label(paint)}
    </>
  );
}

function paintText({ geom, hideText, space }: FigurePaint<TextGeom>): ReactNode {
  if (hideText) return null;
  const { lines } = layoutText(geom.text, geom.style.size, geom.w);

  return (
    <InkText
      lines={lines}
      x={geom.x}
      top={geom.y}
      size={geom.style.size}
      anchor="start"
      color={geom.style.color}
      space={space}
    />
  );
}

export function headPath(resolved: ResolvedConnector): string | undefined {
  const { head } = resolved;

  if (head === undefined) return undefined;

  return `M ${head.left.x} ${head.left.y} L ${head.tip.x} ${head.tip.y} L ${head.right.x} ${head.right.y}`;
}

function paintConnector(paint: FigurePaint<ConnectorGeom>): ReactNode {
  const { geom, resolved, space } = paint;

  if (resolved === undefined) return null;
  const head = headPath(resolved);
  const { color, size } = geom.style;
  const halo = figureHalo(color, space);

  const stroke: OutlineAttributes = {
    fill: "none",
    stroke: figureStroke(color, space),
    strokeWidth: FIGURE_STROKE[size],
    strokeLinecap: "round",
    strokeLinejoin: "round",
  };

  return (
    <>
      {halo !== undefined && (
        // One path for shaft and head: two would darken the halo where they overlap.
        <path
          d={head === undefined ? resolved.path : `${resolved.path} ${head}`}
          {...underlay(halo, FIGURE_STROKE[size])}
        />
      )}
      <path d={resolved.path} {...stroke} />
      {head !== undefined && <path d={head} {...stroke} />}
      {label(paint, paint.halo)}
      {geom.kind === "arrow" && geom.motion !== undefined && (
        <ArrowMotionBadge
          geom={geom}
          resolved={resolved}
          hideText={paint.hideText}
          backing={paint.halo}
          space={space}
          frame={paint.frame}
          {...(paint.scale !== undefined && { scale: paint.scale })}
        />
      )}
    </>
  );
}

type GeomOf<K extends FigureGeom["kind"]> = K extends BoxKind
  ? BoxGeom
  : Extract<FigureGeom, { kind: K }>;

/** One painter per figure kind, so another look (such as hand-drawn) can replace them. */
export interface FigurePainters {
  readonly rect: (paint: FigurePaint<GeomOf<"rect">>) => ReactNode;
  readonly ellipse: (paint: FigurePaint<GeomOf<"ellipse">>) => ReactNode;
  readonly text: (paint: FigurePaint<GeomOf<"text">>) => ReactNode;
  readonly arrow: (paint: FigurePaint<GeomOf<"arrow">>) => ReactNode;
  readonly line: (paint: FigurePaint<GeomOf<"line">>) => ReactNode;
}

export const figurePainters: FigurePainters = {
  rect: paintBox,
  ellipse: paintBox,
  text: paintText,
  arrow: paintConnector,
  line: paintConnector,
};

function paintFigure(paint: FigurePaint): ReactNode {
  const { geom } = paint;

  switch (geom.kind) {
    case "rect":
    case "ellipse":
      return figurePainters[geom.kind]({ ...paint, geom });
    case "text":
      return figurePainters.text({ ...paint, geom });
    case "arrow":
      return figurePainters.arrow({ ...paint, geom });
    case "line":
      return figurePainters.line({ ...paint, geom });
  }
}

type FigureGraphicProps = Omit<FigurePaint, "space" | "frame"> & {
  readonly frame?: FrameSpace | undefined;
};

export const FigureGraphic = memo(function FigureGraphic(paint: FigureGraphicProps) {
  const space = use(FigureInkSpace);
  const bounds = use(FigureFrameBounds);
  const frame = paint.frame ?? bounds;

  return <g pointerEvents="none">{paintFigure({ ...paint, space, frame })}</g>;
});
