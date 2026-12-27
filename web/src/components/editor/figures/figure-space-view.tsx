import { useEffect, useMemo } from "react";

import {
  FIGURE_STROKE,
  type BindBox,
  type FigureGeom,
  type FigureSize,
  type FrameSpace,
} from "../../../../../src/core/figureModel.ts";
import { useMessages } from "../../../i18n/index.ts";
import type { FigureSpaceKey } from "./figure-contract.ts";
import { sameSpace, useSpaceView } from "./figure-engine.ts";
import { HIT_MARGIN, OUTLINE_WIDTH } from "./figure-input.ts";
import { FigureItem, type FigureItemProps } from "./figure-item.tsx";
import {
  composeLookup,
  figureBoxes,
  layered,
  resolvedConnector,
  targetMapOf,
} from "./figure-resolve.ts";
import { FigureSelection } from "./figure-selection.tsx";
import type { TextTarget } from "./figure-text-commit.ts";
import { figureMeasure } from "./figure-text.ts";
import { figureTools, useFigureTools } from "./figure-tools.ts";
import { FigureMotionLabels } from "./figure-view.tsx";

/** The board's stage color: the muted tint over the page background. */
const CANVAS_HALO = "color-mix(in oklab, var(--muted) 20%, var(--background))";

export interface SpaceInput {
  readonly space: FigureSpaceKey;
  readonly stored: readonly FigureGeom[];
  readonly targets: readonly BindBox[];
  readonly targetOverrides?: ReadonlyMap<string, BindBox> | undefined;
  readonly selected: readonly string[];
  readonly interactive: boolean;
  /** Screen pixels per space unit. */
  readonly scale: number;
  readonly frame: FrameSpace | undefined;
}

function LocalizedItem(props: FigureItemProps) {
  return (
    <FigureMotionLabels value={useMessages().canvasFigures.motions}>
      <FigureItem {...props} />
    </FigureMotionLabels>
  );
}

/** What one space shows right now: stored figures with writes in flight and the live gesture. */
export function useSpaceFigures(input: SpaceInput) {
  const { space, stored, targets, targetOverrides, selected, interactive, scale, frame } = input;
  const view = useSpaceView(space);
  const tools = useFigureTools();

  const figures = useMemo(() => {
    const overlays = view.live === undefined ? view.pending : [...view.pending, view.live];
    const all = layered(stored, overlays);

    return view.draft === undefined ? all : [...all, view.draft];
  }, [stored, view]);

  const targetMap = useMemo(() => targetMapOf(targets), [targets]);
  const figureMap = useMemo(() => targetMapOf(figureBoxes(figures, figureMeasure)), [figures]);

  const lookup = useMemo(
    () => composeLookup(targetMap, figureMap, targetOverrides),
    [targetMap, figureMap, targetOverrides],
  );

  const resolve = (geom: FigureGeom) =>
    geom.kind === "arrow" || geom.kind === "line" ? resolvedConnector(geom, lookup) : undefined;

  const chosen = new Set(view.live?.selection ?? selected);

  const editingId =
    tools.editing !== undefined && sameSpace(tools.editing.space, space)
      ? tools.editing.id
      : undefined;

  const editingGeom = figures.find((geom) => geom.id === editingId);
  const orphaned = editingId !== undefined && editingGeom === undefined;

  useEffect(() => {
    const { editing } = figureTools.get();

    if (
      orphaned &&
      editing?.id === editingId &&
      editing !== undefined &&
      sameSpace(editing.space, space)
    )
      figureTools.set({ editing: undefined });
  }, [orphaned, editingId, space]);

  const quiet = tools.tool !== undefined || tools.gesture;

  const hit = (size: FigureSize) => `${(2 * HIT_MARGIN) / scale + FIGURE_STROKE[size]}px`;

  const metrics = {
    hitS: hit("s"),
    hitM: hit("m"),
    hitL: hit("l"),
    hitXl: hit("xl"),
    line: `${OUTLINE_WIDTH / scale}px`,
    cursor: tools.tool === undefined ? "default" : "crosshair",
  };

  const items = figures.map((geom) => {
    const Item = geom.kind === "arrow" && geom.motion !== undefined ? LocalizedItem : FigureItem;

    return (
      <Item
        key={geom.id}
        geom={geom}
        resolved={resolve(geom)}
        halo={space.kind === "canvas" ? CANVAS_HALO : "var(--muted)"}
        selected={chosen.has(geom.id)}
        interactive={interactive}
        editing={geom.id === editingId}
        frame={frame}
        scale={scale}
      />
    );
  });

  const picked = figures.filter((geom) => chosen.has(geom.id));
  const onlyFigures = picked.length === chosen.size;

  const selection = (
    <FigureSelection
      figures={picked}
      resolve={resolve}
      lookup={lookup}
      measure={figureMeasure}
      scale={scale}
      handles={interactive && onlyFigures && view.live?.moving !== true && editingId === undefined}
      guides={view.live?.guides ?? []}
      highlight={view.live?.highlight}
    />
  );

  const editor: TextTarget | undefined =
    editingGeom === undefined
      ? undefined
      : {
          space,
          geom: editingGeom,
          draft: view.draft?.id === editingGeom.id,
          lookup,
          frame,
        };

  return {
    items,
    selection,
    editor,
    editorResolved: editingGeom === undefined ? undefined : resolve(editingGeom),
    metrics,
    quiet,
  };
}
