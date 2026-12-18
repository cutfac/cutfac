import { Effect, Result, Schema } from "effect";

import {
  applyCanvasEdit,
  CanvasEditOp,
  MAX_CANVAS_CHANGES,
  type CanvasApplied,
  type CanvasChangeRecord,
  type CanvasEdit,
  type CanvasRequest,
  type CanvasTarget,
} from "./canvasChange.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { getItem } from "./items.ts";
import { canvasOf } from "./planningCanvas.ts";
import { readPlanning, writePlanning } from "./planningFile.ts";
import { nowIso } from "./time.ts";

const sameOps = Schema.toEquivalence(Schema.Array(CanvasEditOp));

const appliedOf = (record: CanvasChangeRecord, replay: boolean): CanvasApplied => {
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  for (const entry of record.entries) {
    if (entry.change === "changed") changed.push(entry.id);
    else if (entry.change === "added") added.push(entry.id);
    else removed.push(entry.id);
  }

  return { changed, added, removed, skipped: record.skipped, replay };
};

/**
 * Check a board selection against the saved canvas and record the planning revision it was made
 * at. Fails with InvalidRequest naming any selected id that is no longer on the canvas.
 */
export const prepareCanvasRequest = Effect.fn("canvas.prepareRequest")(function* (
  itemId: string,
  target: CanvasTarget,
) {
  const item = yield* getItem(itemId);
  const book = yield* readPlanning(item);
  const ids = new Set(canvasOf(book).items.map((entry) => entry.id));

  if (target.selected.some((id) => !ids.has(id)))
    return yield* new InvalidRequest({
      message: "Some selected canvas items are gone. Select them again.",
    });

  const request: CanvasRequest = {
    selected: target.selected,
    revision: book.revision ?? 0,
  };

  return request;
});

/**
 * Apply an agent's canvas edit for a request as one planning write under the item's planning lock.
 * A replay with the same ops returns the recorded result with `replay: true` and writes nothing; a
 * second, different edit for the same request is refused.
 */
export const applyAgentCanvas = Effect.fn("canvas.applyAgent")(
  function* (itemId: string, feedbackId: string, request: CanvasRequest, edit: CanvasEdit) {
    const item = yield* getItem(itemId);
    const book = yield* readPlanning(item);
    const records = book.canvasChanges ?? [];
    const existing = records.find((record) => record.feedback === feedbackId);

    if (existing !== undefined) {
      if (!sameOps(existing.ops, edit.ops))
        return yield* new InvalidRequest({
          message:
            "This request's canvas change is already applied. Ask for more in a new request.",
        });

      return appliedOf(existing, true);
    }

    const entry = item.doc.feedback.find((candidate) => candidate.id === feedbackId);

    if (entry === undefined)
      return yield* new InvalidRequest({
        message: "This request is not on this item. Ask for more in a new request.",
      });

    if (entry.status !== "open")
      return yield* new InvalidRequest({
        message: "This request is already resolved. Ask for more in a new request.",
      });

    const canvas = canvasOf(book);
    const stamp = (book.revision ?? 0) + 1;
    const at = yield* nowIso;

    const applied = applyCanvasEdit({
      canvas,
      request,
      edit,
      feedback: feedbackId,
      stamp,
      at,
    });

    if (Result.isFailure(applied))
      return yield* applied.failure.conflict
        ? new Conflict({ message: applied.failure.message })
        : new InvalidRequest({ message: applied.failure.message });

    yield* writePlanning(item, {
      ...book,
      canvas: applied.success.canvas,
      canvasChanges: [...records, applied.success.record].slice(-MAX_CANVAS_CHANGES),
    });

    return applied.success.applied;
  },
  (effect, itemId) => withItemLock("planning", { id: itemId }, effect),
);
