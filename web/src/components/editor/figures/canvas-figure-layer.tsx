import { ViewportPortal, useViewportStore } from "@xyflow/react";
import { useMemo } from "react";

import { cn } from "@/lib/utils";

import type { CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import type { BindBox } from "../../../../../src/core/figureModel.ts";
import { CanvasFigurePins } from "../canvas-figure-pins.tsx";
import { CANVAS_SPACE } from "./figure-press.ts";
import { canvasGeom } from "./figure-resolve.ts";
import { useSpaceFigures } from "./figure-space-view.tsx";
import { FigureTextEditor } from "./figure-text-editor.tsx";

export interface CanvasFigureLayerProps {
  readonly figures: readonly CanvasFigure[];
  readonly targets: readonly BindBox[];
  readonly selected: readonly string[];
  readonly disabled: boolean;
}

export function CanvasFigureLayer({
  figures,
  targets,
  selected,
  disabled,
}: CanvasFigureLayerProps) {
  const zoom = useViewportStore((state) => state.transform[2]);
  const stored = useMemo(() => figures.map(canvasGeom), [figures]);

  const { items, selection, editor, editorResolved, metrics, quiet } = useSpaceFigures({
    space: CANVAS_SPACE,
    stored,
    targets,
    selected,
    interactive: !disabled,
    scale: zoom,
    frame: undefined,
  });

  return (
    <ViewportPortal>
      <svg
        data-figure-layer="canvas"
        aria-hidden
        width={1}
        height={1}
        className={cn(
          "pointer-events-none absolute top-0 left-0 z-2000 overflow-visible",
          quiet && "[&_[data-figure-hover]]:hidden",
        )}
        style={{
          "--figure-hit-s": metrics.hitS,
          "--figure-hit-m": metrics.hitM,
          "--figure-hit-l": metrics.hitL,
          "--figure-hit-xl": metrics.hitXl,
          "--figure-line": metrics.line,
          "--figure-cursor": metrics.cursor,
        }}
      >
        {items}
        {selection}
      </svg>
      <CanvasFigurePins figures={figures} targets={targets} selected={selected} />
      {editor !== undefined && (
        <FigureTextEditor key={editor.geom.id} target={editor} resolved={editorResolved} unit={1} />
      )}
    </ViewportPortal>
  );
}
