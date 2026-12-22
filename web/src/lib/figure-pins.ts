import { Option } from "effect";

import { isFigure } from "../../../src/core/canvasFigure.ts";
import type { PlanningCanvas } from "../../../src/core/planningCanvas.ts";
import type { Shot } from "../../../src/core/storyboard.ts";
import type { Feedback, ItemDetail } from "../api.ts";
import { inOrder, pinState, type Pin, type PinState } from "./requests.ts";
import type { LiveRun } from "./run.ts";

/** Requests still in play on one shape, in the order the chat numbers them. */
export interface FigurePinGroup {
  readonly figureId: string;
  readonly pins: readonly [Pin, ...Pin[]];
}

/**
 * Where a canvas or cut request stands on its figures. Those requests have no media or edit
 * context, so a finished run is waiting for review and an unrun open one is waiting its turn.
 */
export function figurePinState(
  item: ItemDetail,
  feedback: Feedback,
  live: LiveRun,
): Option.Option<PinState> {
  const state = pinState(item, feedback, live);

  if (Option.isSome(state)) return state;

  if (feedback.status !== "open" || feedback.decision !== undefined) return Option.none();

  if (feedback.run?.status === "done") return Option.some("review");

  if (feedback.run === undefined) return Option.some("waiting");

  return Option.none();
}

function group(entries: ReadonlyArray<readonly [string, Pin]>): FigurePinGroup[] {
  const groups = new Map<string, Pin[]>();

  for (const [figureId, pin] of entries) {
    const pins = groups.get(figureId);

    if (pins === undefined) groups.set(figureId, [pin]);
    else if (!pins.some((entry) => entry.feedback.id === pin.feedback.id)) pins.push(pin);
  }

  return [...groups].flatMap(([figureId, pins]): FigurePinGroup[] => {
    const [first, ...rest] = pins;

    return first === undefined ? [] : [{ figureId, pins: [first, ...rest] }];
  });
}

/** The requests in play on figures still on the canvas, numbered as the chat numbers them. */
export function canvasFigurePins(
  item: ItemDetail,
  canvas: PlanningCanvas,
  live: LiveRun,
  hiddenIds?: ReadonlySet<string>,
): FigurePinGroup[] {
  const figures = new Set(canvas.items.filter(isFigure).map((entry) => entry.id));
  const entries: Array<readonly [string, Pin]> = [];

  inOrder(item).forEach((feedback, index) => {
    const selected = feedback.canvas?.selected;

    if (!selected?.length) return;
    const state = figurePinState(item, feedback, live);

    if (Option.isNone(state)) return;

    for (const id of selected) {
      if (!figures.has(id) || hiddenIds?.has(id) === true) continue;
      entries.push([id, { feedback, number: index + 1, state: state.value }]);
    }
  });

  return group(entries);
}

/** The requests in play on a cut's figures, matched by shot id or number, numbered as the chat does. */
export function cutFigurePins(
  item: ItemDetail,
  shot: Shot,
  shotNumber: number,
  live: LiveRun,
  hiddenIds?: ReadonlySet<string>,
): FigurePinGroup[] {
  const present = new Set(shot.figures?.map((figure) => figure.id));
  const entries: Array<readonly [string, Pin]> = [];

  inOrder(item).forEach((feedback, index) => {
    const edit = feedback.storyboard;
    const figures = edit?.figures;

    if (edit === undefined || !figures?.length) return;

    const shotIds = edit.shotIds;

    const matches = shotIds?.length
      ? shot.id !== undefined && shotIds.includes(shot.id)
      : edit.selected.includes(shotNumber);

    if (!matches) return;

    const state = figurePinState(item, feedback, live);

    if (Option.isNone(state)) return;

    for (const figureId of figures) {
      if (!present.has(figureId) || hiddenIds?.has(figureId) === true) continue;
      entries.push([figureId, { feedback, number: index + 1, state: state.value }]);
    }
  });

  return group(entries);
}
