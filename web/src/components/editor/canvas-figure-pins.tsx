import { useSyncExternalStore } from "react";

import type { CanvasFigure } from "../../../../src/core/canvasFigure.ts";
import { figureBounds } from "../../../../src/core/figureGeometry.ts";
import { targetKey, type BindBox } from "../../../../src/core/figureModel.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { canvasFigurePins, cutFigurePins } from "../../lib/figure-pins.ts";
import type { LiveRun } from "../../lib/run.ts";
import type { StoryState } from "../../lib/story-machine.ts";
import type { Shot } from "../../lib/storyboard.ts";
import { clampUnit, percent } from "../../lib/target.ts";
import { FigurePinCluster } from "./figure-pin-badge.tsx";
import { cutFrame, cutGeom, figureBoxes as bindBoxes, lookupOf } from "./figures/figure-resolve.ts";
import { figureBoxes } from "./figures/figure-targets.ts";
import { figureMeasure } from "./figures/figure-text.ts";
import { usePlanning } from "./planning-context.ts";
import { useStoryInteraction } from "./story-interaction.tsx";

function useLiveRun(session: ReturnType<typeof useEditorSession>): LiveRun {
  return useSyncExternalStore(session.subscribeRun, session.getRun);
}

function useInteractionState(): StoryState | undefined {
  const interaction = useStoryInteraction();

  return interaction?.state;
}

/** Hide a selected figure's pins while its inline prompt is open. */
function promptHidden(state: StoryState | undefined, selected: readonly string[]) {
  if (state === undefined || selected.length === 0) return undefined;

  return state.matches({ ready: "asking" }) || state.matches("submitting")
    ? new Set(selected)
    : undefined;
}

/** The requests in play on the canvas's figures, pinned at each shape's top-right corner. */
export function CanvasFigurePins({
  figures,
  targets,
  targetOverrides,
  selected,
}: {
  figures: readonly CanvasFigure[];
  targets: readonly BindBox[];
  targetOverrides?: ReadonlyMap<string, BindBox> | undefined;
  selected: readonly string[];
}) {
  const planning = usePlanning();
  const session = useEditorSession();
  const state = useInteractionState();
  const live = useLiveRun(session);

  if (planning === undefined) return null;

  const groups = canvasFigurePins(
    planning.item,
    planning.canvas,
    live,
    promptHidden(state, selected),
  );

  if (groups.length === 0) return null;

  const effectiveTargets = targetOverrides?.size
    ? targets.map((box) => targetOverrides.get(targetKey(box.target)) ?? box)
    : targets;

  const boxes = new Map(figureBoxes(figures, effectiveTargets).map((box) => [box.id, box]));

  return (
    <div className="pointer-events-none absolute top-0 left-0 z-2010">
      {groups.map((group) => {
        const box = boxes.get(group.figureId);

        if (box === undefined) return null;

        return (
          <FigurePinCluster
            key={group.figureId}
            pins={group.pins}
            className="pointer-events-auto absolute top-(--y) left-(--x) -translate-x-1/2 -translate-y-1/2"
            style={{ "--x": `${box.x + box.width}px`, "--y": `${box.y}px` }}
          />
        );
      })}
    </div>
  );
}

/** The requests in play on a cut's figures, pinned at each shape's top-right corner. */
export function CutFigurePins({
  shot,
  number,
  ratio,
  selectedFigures,
}: {
  shot: Shot;
  number: number;
  ratio: number;
  selectedFigures?: readonly string[] | undefined;
}) {
  const planning = usePlanning();
  const session = useEditorSession();
  const state = useInteractionState();
  const live = useLiveRun(session);

  if (planning === undefined) return null;

  const selected = selectedFigures ?? [];
  const groups = cutFigurePins(planning.item, shot, number, live, promptHidden(state, selected));

  if (groups.length === 0) return null;

  const frame = cutFrame(ratio);

  const geoms = new Map(
    (shot.figures ?? []).map((figure) => [figure.id, cutGeom(figure, frame)] as const),
  );

  const lookup = lookupOf(bindBoxes([...geoms.values()], figureMeasure));

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {groups.map((group) => {
        const geom = geoms.get(group.figureId);

        if (geom === undefined) return null;

        const box = figureBounds(geom, lookup, figureMeasure);

        return (
          <FigurePinCluster
            key={group.figureId}
            pins={group.pins}
            className="pointer-events-auto absolute top-(--y) left-(--x) -translate-x-1/2 -translate-y-1/2"
            style={{
              "--x": percent(clampUnit((box.x + box.w) / frame.width)),
              "--y": percent(clampUnit(box.y / frame.height)),
            }}
          />
        );
      })}
    </div>
  );
}
