import { useMemo, type ReactNode } from "react";

import type { CutFigure } from "../../../../../src/core/cutFigure.ts";
import { useMessages } from "../../../i18n/index.ts";
import { cutFrame, cutGeom, figureBoxes, lookupOf, resolvedConnector } from "./figure-resolve.ts";
import { figureMeasure } from "./figure-text.ts";
import {
  FigureFrameBounds,
  FigureGraphic,
  FigureInkSpace,
  FigureMotionLabels,
} from "./figure-view.tsx";

export interface CutFiguresViewProps {
  readonly figures: readonly CutFigure[];
  readonly ratio: number;
}

function LocalizedMotion({ children }: { children: ReactNode }) {
  return (
    <FigureMotionLabels value={useMessages().canvasFigures.motions}>{children}</FigureMotionLabels>
  );
}

/** A cut's figures, read-only, filling the nearest positioned ancestor (the picture). */
export function CutFiguresView({ figures, ratio }: CutFiguresViewProps) {
  const frame = useMemo(() => cutFrame(ratio), [ratio]);
  const geoms = useMemo(() => figures.map((figure) => cutGeom(figure, frame)), [figures, frame]);
  const lookup = useMemo(() => lookupOf(figureBoxes(geoms, figureMeasure)), [geoms]);

  if (geoms.length === 0) return null;

  const graphics = geoms.map((geom) => (
    <FigureGraphic
      key={geom.id}
      geom={geom}
      resolved={
        geom.kind === "arrow" || geom.kind === "line" ? resolvedConnector(geom, lookup) : undefined
      }
      halo="var(--muted)"
      hideText={false}
    />
  ));

  return (
    <svg
      aria-hidden
      data-cut-figures-view
      viewBox={`0 0 ${frame.width} ${frame.height}`}
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 size-full overflow-hidden"
    >
      <FigureFrameBounds value={frame}>
        <FigureInkSpace value="cut">
          {geoms.some((geom) => geom.kind === "arrow" && geom.motion !== undefined) ? (
            <LocalizedMotion>{graphics}</LocalizedMotion>
          ) : (
            graphics
          )}
        </FigureInkSpace>
      </FigureFrameBounds>
    </svg>
  );
}
