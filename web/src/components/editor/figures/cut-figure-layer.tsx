import { useViewportStore } from "@xyflow/react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import type { CutFigure } from "../../../../../src/core/cutFigure.ts";
import type { FigureSpaceKey } from "./figure-contract.ts";
import { cutFrame, cutGeom } from "./figure-resolve.ts";
import { useSpaceFigures } from "./figure-space-view.tsx";
import { FigureTextEditor } from "./figure-text-editor.tsx";
import { FigureInkSpace } from "./figure-view.tsx";

export interface CutFigureLayerProps {
  readonly shotId: string;
  readonly number: number;
  readonly figures: readonly CutFigure[];
  readonly ratio: number;
  readonly editable: boolean;
  readonly selected: readonly string[];
}

const NO_TARGETS: readonly never[] = [];

function useLayoutWidth() {
  const element = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = element.current;

    if (node === null) return;
    setWidth(node.offsetWidth);
    const view = node.ownerDocument.defaultView;

    if (view === null) return;

    const observer = new view.ResizeObserver(([entry]) => {
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });

    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  return [element, width] as const;
}

export function CutFigureLayer({
  shotId,
  number,
  figures,
  ratio,
  editable,
  selected,
}: CutFigureLayerProps) {
  const space = useMemo<FigureSpaceKey>(() => ({ kind: "cut", shotId }), [shotId]);
  const frame = useMemo(() => cutFrame(ratio), [ratio]);
  const zoom = useViewportStore((state) => state.transform[2]);
  const [element, width] = useLayoutWidth();
  const unit = width > 0 ? width / frame.width : 1;
  const stored = useMemo(() => figures.map((figure) => cutGeom(figure, frame)), [figures, frame]);

  const { items, selection, editor, editorResolved, metrics, quiet } = useSpaceFigures({
    space,
    stored,
    targets: NO_TARGETS,
    selected,
    interactive: editable,
    scale: unit * zoom,
    frame,
  });

  const box = `0 0 ${frame.width} ${frame.height}`;

  return (
    <div
      ref={element}
      data-cut-figures={shotId}
      data-cut-number={number}
      className={cn(
        "pointer-events-none absolute inset-0",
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
      <div className="absolute inset-0 overflow-hidden rounded-2xl">
        <svg
          aria-hidden
          viewBox={box}
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
        >
          <FigureInkSpace value="cut">{items}</FigureInkSpace>
        </svg>
      </div>
      <svg
        aria-hidden
        viewBox={box}
        preserveAspectRatio="none"
        className="absolute inset-0 size-full overflow-visible"
      >
        {selection}
      </svg>
      {editor !== undefined && (
        <FigureTextEditor
          key={editor.geom.id}
          target={editor}
          resolved={editorResolved}
          unit={unit}
        />
      )}
    </div>
  );
}
