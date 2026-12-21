import { Schema } from "effect";

import { CutFigures, type CutFigure } from "../../../../../src/core/cutFigure.ts";
import type { CanvasOp } from "../../../../../src/core/planningCanvas.ts";
import { messages } from "../../../i18n/index.ts";
import { MAX_CUT_FIGURES } from "./figure-commit.ts";
import type { FigureGestureContext, FigureSpaceKey, SelectMode } from "./figure-contract.ts";
import { figureEngine, stillCurrent } from "./figure-engine.ts";

const validCut = Schema.is(CutFigures);

/**
 * Writes canvas ops; false when not applied. The board draws a queued write itself, in order with
 * the undos and redos queued after it, so no overlay is held over it: one would hide them.
 */
export async function writeCanvas(
  ctx: FigureGestureContext,
  ops: readonly CanvasOp[],
): Promise<boolean> {
  try {
    return await ctx.commitCanvas(ops);
  } catch {
    return false;
  }
}

/**
 * Applies one cut update when it gives a valid figure list, and tells the user when it can't.
 * The update returns undefined to leave the cut as it is.
 */
export function writeCut(
  ctx: FigureGestureContext,
  shotId: string,
  update: (current: readonly CutFigure[]) => readonly CutFigure[] | undefined,
): boolean {
  const t = messages().canvasFigures;
  let refusal: string | undefined;
  let changed = false;

  const saved = ctx.updateShot(shotId, (current) => {
    const next = update(current);

    if (next === undefined) return current;
    const count = next.length;

    if (!validCut(next)) {
      refusal = count > MAX_CUT_FIGURES ? t.cutFull : t.cutBounds;

      return current;
    }

    changed = true;

    return next;
  });

  if (!saved) ctx.notify(t.cutLocked);
  else if (refusal !== undefined) ctx.notify(refusal);

  return saved && changed;
}

const selectionKey = (ctx: FigureGestureContext | undefined) =>
  JSON.stringify([ctx?.selected ?? [], ctx?.cutSelected ?? null]);

/**
 * Selects once a write is applied, unless the board, the gesture or the selection changed while it
 * was in flight.
 */
export function selectWhenSaved(
  saved: Promise<boolean>,
  ids: readonly string[],
  mode: SelectMode,
  space: FigureSpaceKey,
): void {
  const current = stillCurrent();
  const before = selectionKey(figureEngine.context());

  void saved.then((ok) => {
    const ctx = figureEngine.context();

    if (ok && ctx !== undefined && current() && selectionKey(ctx) === before)
      ctx.select(ids, mode, space);
  });
}
