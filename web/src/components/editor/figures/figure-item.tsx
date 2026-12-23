import { memo, type ReactNode } from "react";

import type {
  FigureGeom,
  FigureSize,
  FrameSpace,
  ResolvedConnector,
} from "../../../../../src/core/figureModel.ts";
import { hasLabel, labelLayout } from "./figure-label.ts";
import { layoutText } from "./figure-text.ts";
import { FigureGraphic, boxOutline, headPath, type OutlineAttributes } from "./figure-view.tsx";

export interface FigureItemProps {
  readonly geom: FigureGeom;
  readonly resolved: ResolvedConnector | undefined;
  readonly halo: string;
  readonly selected: boolean;
  readonly interactive: boolean;
  readonly editing: boolean;
  readonly frame?: FrameSpace | undefined;
  /** Screen pixels per space unit, so low zoom keeps arrow badges clear of handles. */
  readonly scale?: number;
}

/** Hit strokes read their width from `--figure-hit-<size>`, set per zoom on the layer. */
const HIT_WIDTH: Readonly<Record<FigureSize, string>> = {
  s: "cursor-(--figure-cursor) stroke-(length:--figure-hit-s)",
  m: "cursor-(--figure-cursor) stroke-(length:--figure-hit-m)",
  l: "cursor-(--figure-cursor) stroke-(length:--figure-hit-l)",
  xl: "cursor-(--figure-cursor) stroke-(length:--figure-hit-xl)",
};

const HIT_AREA = "cursor-(--figure-cursor)";

/** The line around a figure: its own outline for boxes and connectors, the text box for text. */
export function figureOutline(
  geom: FigureGeom,
  resolved: ResolvedConnector | undefined,
  attributes: OutlineAttributes,
): ReactNode {
  switch (geom.kind) {
    case "rect":
    case "ellipse":
      return boxOutline(geom, attributes);
    case "text": {
      const { w, h } = layoutText(geom.text, geom.style.size, geom.w);

      return <rect x={geom.x} y={geom.y} width={w} height={h} {...attributes} />;
    }

    case "arrow":
    case "line": {
      if (resolved === undefined) return null;
      const head = headPath(resolved);

      return (
        <path d={head === undefined ? resolved.path : `${resolved.path} ${head}`} {...attributes} />
      );
    }
  }
}

function labelHit(geom: FigureGeom, resolved: ResolvedConnector | undefined) {
  if (!hasLabel(geom) || geom.text === undefined || geom.text === "") return null;
  const { x, y, w, h } = labelLayout(geom, resolved);

  return (
    <rect x={x} y={y} width={w} height={h} fill="none" pointerEvents="all" className={HIT_AREA} />
  );
}

function HitArea({
  geom,
  resolved,
  selected,
}: Pick<FigureItemProps, "geom" | "resolved" | "selected">) {
  if (geom.kind === "text")
    return figureOutline(geom, resolved, {
      fill: "none",
      pointerEvents: "all",
      className: HIT_AREA,
    });

  const inside =
    (geom.kind === "rect" || geom.kind === "ellipse") && (geom.style.fill !== "none" || selected);

  return (
    <>
      {figureOutline(geom, resolved, {
        fill: "none",
        stroke: "transparent",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        pointerEvents: "stroke",
        className: HIT_WIDTH[geom.style.size],
      })}
      {inside &&
        boxOutline(geom, {
          fill: "none",
          stroke: "none",
          pointerEvents: "fill",
          className: HIT_AREA,
        })}
      {labelHit(geom, resolved)}
    </>
  );
}

export const FigureItem = memo(function FigureItem(props: FigureItemProps) {
  const { geom, resolved, halo, selected, interactive, editing, frame, scale = 1 } = props;

  return (
    <g
      data-figure-id={geom.id}
      {...(interactive && { "data-figure-ui": "" })}
      className="group/figure"
    >
      <FigureGraphic
        geom={geom}
        resolved={resolved}
        halo={halo}
        hideText={editing}
        frame={frame}
        scale={scale}
      />
      {interactive && <HitArea geom={geom} resolved={resolved} selected={selected} />}
      {interactive && !selected && (
        <g
          data-figure-hover
          pointerEvents="none"
          className="opacity-0 group-hover/figure:opacity-100"
        >
          {figureOutline(geom, resolved, {
            fill: "none",
            stroke: "var(--selection)",
            className: "stroke-(length:--figure-line)",
          })}
        </g>
      )}
    </g>
  );
});
