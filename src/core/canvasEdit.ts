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
import { canvasFingerprints } from "./canvasFingerprint.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { getItem, type Item } from "./items.ts";
import type { Planning } from "./planning.ts";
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
 * Check a board selection against `book`'s canvas and record the planning revision it was made at,
 * with the fingerprint of each item the request may change. Fails with InvalidRequest when a
 * selected id is no longer on the canvas.
 */
export const canvasRequestOf = (book: Planning, target: CanvasTarget) => {
  const { items } = canvasOf(book);
  const ids = new Set(items.map((entry) => entry.id));

  if (target.selected.some((id) => !ids.has(id)))
    return Effect.fail(
      new InvalidRequest({ message: "Some selected canvas items are gone. Select them again." }),
    );

  return Effect.succeed<CanvasRequest>({
    selected: target.selected,
    revision: book.revision ?? 0,
    fingerprints: canvasFingerprints(items, target.selected),
  });
};

/** `canvasRequestOf` the item's saved plan. */
export const prepareCanvasRequest = Effect.fn("canvas.prepareRequest")(function* (
  itemId: string,
  target: CanvasTarget,
) {
  return yield* canvasRequestOf(yield* readPlanning(yield* getItem(itemId)), target);
});

/**
 * Apply an agent's canvas edit for a request to a plan without saving it, as the next planning
 * revision. A replay with the same ops returns the plan unchanged and the recorded result with
 * `replay: true`; a second, different edit for the same request is refused.
 */
export const editCanvasOf = Effect.fn("canvas.editOf")(function* (
  book: Planning,
  item: Item,
  feedbackId: string,
  request: CanvasRequest,
  edit: CanvasEdit,
) {
  const records = book.canvasChanges ?? [];
  const existing = records.find((record) => record.feedback === feedbackId);

  if (existing !== undefined) {
    if (!sameOps(existing.ops, edit.ops))
      return yield* new InvalidRequest({
        message: "This request's canvas change is already applied. Ask for more in a new request.",
      });

    return { book, applied: appliedOf(existing, true) };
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

  const applied = applyCanvasEdit({
    canvas: canvasOf(book),
    book,
    request,
    edit,
    feedback: feedbackId,
    stamp: (book.revision ?? 0) + 1,
    at: yield* nowIso,
  });

  if (Result.isFailure(applied))
    return yield* applied.failure.conflict
      ? new Conflict({ message: applied.failure.message })
      : new InvalidRequest({ message: applied.failure.message });

  const next: Planning = {
    ...book,
    canvas: applied.success.canvas,
    canvasChanges: [...records, applied.success.record].slice(-MAX_CANVAS_CHANGES),
  };

  return { book: next, applied: applied.success.applied };
});

/** Apply an agent's canvas edit for a request as one planning write under the planning lock. */
export const applyAgentCanvas = Effect.fn("canvas.applyAgent")(
  function* (itemId: string, feedbackId: string, request: CanvasRequest, edit: CanvasEdit) {
    const item = yield* getItem(itemId);
    const book = yield* readPlanning(item);
    const edited = yield* editCanvasOf(book, item, feedbackId, request, edit);

    if (edited.book !== book) yield* writePlanning(item, edited.book);

    return edited.applied;
  },
  (effect, itemId) => withItemLock("planning", { id: itemId }, effect),
);
