import { memo, type ReactNode, type SVGAttributes } from "react";

import {
  FIGURE_FONT,
  FIGURE_STROKE,
  type BoxKind,
  type FigureGeom,
  type FigureSize,
  type ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import { hasLabel, labelLayout } from "./figure-label.ts";
import { figureFill, figureStroke } from "./figure-palette.ts";
import { LINE_HEIGHT, layoutText } from "./figure-text.ts";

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
>;

export interface FigurePaint<G extends FigureGeom = FigureGeom> {
  readonly geom: G;
  readonly resolved: ResolvedConnector | undefined;
  /** Painted behind arrow labels so the shaft doesn't cross the letters. */
  readonly halo: string;
  /** Leaves the text out while the inline editor shows it. */
  readonly hideText: boolean;
}

interface Lines {
  readonly lines: readonly string[];
  readonly x: number;
  readonly top: number;
  readonly size: FigureSize;
  readonly anchor: "start" | "middle";
  readonly fill: string;
  readonly halo?: string;
}

function TextLines({ lines, x, top, size, anchor, fill, halo }: Lines) {
  const font = FIGURE_FONT[size];

  return (
    <text
      x={x}
      y={top}
      fontSize={font}
      fill={fill}
      textAnchor={anchor}
      dominantBaseline="central"
      className="font-sans whitespace-pre"
      {...(halo !== undefined && {
        stroke: halo,
        strokeWidth: font * 0.4,
        strokeLinejoin: "round" as const,
        paintOrder: "stroke",
      })}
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

function label(paint: FigurePaint, halo?: string): ReactNode {
  const { geom, resolved, hideText } = paint;

  if (hideText || !hasLabel(geom) || geom.text === undefined || geom.text === "") return null;
  const layout = labelLayout(geom, resolved);

  return (
    <TextLines
      lines={layout.lines}
      x={layout.center.x}
      top={layout.y}
      size={geom.style.size}
      anchor="middle"
      fill={figureStroke(geom.style.color)}
      {...(halo !== undefined && { halo })}
    />
  );
}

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
  const { color, fill, size } = paint.geom.style;

  return (
    <>
      {boxOutline(paint.geom, {
        fill: figureFill(color, fill),
        stroke: figureStroke(color),
        strokeWidth: FIGURE_STROKE[size],
        strokeLinejoin: "round",
      })}
      {label(paint)}
    </>
  );
}

function paintText({ geom, hideText }: FigurePaint<TextGeom>): ReactNode {
  if (hideText) return null;
  const { lines } = layoutText(geom.text, geom.style.size, geom.w);

  return (
    <TextLines
      lines={lines}
      x={geom.x}
      top={geom.y}
      size={geom.style.size}
      anchor="start"
      fill={figureStroke(geom.style.color)}
    />
  );
}

export function headPath(resolved: ResolvedConnector): string | undefined {
  const { head } = resolved;

  if (head === undefined) return undefined;

  return `M ${head.left.x} ${head.left.y} L ${head.tip.x} ${head.tip.y} L ${head.right.x} ${head.right.y}`;
}

function paintConnector(paint: FigurePaint<ConnectorGeom>): ReactNode {
  const { geom, resolved } = paint;

  if (resolved === undefined) return null;
  const head = headPath(resolved);

  const stroke: OutlineAttributes = {
    fill: "none",
    stroke: figureStroke(geom.style.color),
    strokeWidth: FIGURE_STROKE[geom.style.size],
    strokeLinecap: "round",
    strokeLinejoin: "round",
  };

  return (
    <>
      <path d={resolved.path} {...stroke} />
      {head !== undefined && <path d={head} {...stroke} />}
      {label(paint, paint.halo)}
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

export const FigureGraphic = memo(function FigureGraphic(paint: FigurePaint) {
  return <g pointerEvents="none">{paintFigure(paint)}</g>;
});
