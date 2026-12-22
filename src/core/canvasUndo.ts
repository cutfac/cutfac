import { Result } from "effect";

import type { CanvasChangeRecord, CanvasSkip } from "./canvasChange.ts";
import { frozenArrows } from "./canvasFigureEdit.ts";
import { blockedRemovals, canvasFingerprint } from "./canvasFingerprint.ts";
import { canvasLookup } from "./canvasLayout.ts";
import type { Planning } from "./planning.ts";
import {
  MAX_CANVAS_ITEMS,
  type CanvasItem,
  type CanvasRefusal,
  type PlanningCanvas,
} from "./planningCanvas.ts";

const refuse = (message: string) => Result.fail({ conflict: false, message });

const undoSkipReason = "changed after the agent's change";

/**
 * Put the items a recorded change touched back the way they were. Items changed after the change
 * (content unlike the change left it; for older records, `rev !== record.revision`) are skipped
 * and reported. Returns the record marked undone.
 */
export function undoCanvasEdit(
  canvas: PlanningCanvas,
  record: CanvasChangeRecord,
  stamp: number,
  at: string,
  book?: Planning,
): Result.Result<{ canvas: PlanningCanvas; record: CanvasChangeRecord }, CanvasRefusal> {
  if (record.undone !== undefined) return Result.succeed({ canvas, record });

  let items: ReadonlyArray<CanvasItem> = canvas.items;
  const skipped: CanvasSkip[] = [];
  const restore: Array<{ index: number; item: CanvasItem }> = [];
  const removed: string[] = [];
  const left = record.fingerprints;

  const asLeft = (item: CanvasItem | undefined): item is CanvasItem =>
    item !== undefined &&
    item.rev === record.revision &&
    (left === undefined || left[item.id] === canvasFingerprint(item));

  const blocked = blockedRemovals(canvas.items, (arrow) => !asLeft(arrow));

  for (const entry of record.entries) {
    const index = items.findIndex((item) => item.id === entry.id);

    if (entry.change === "added") {
      const item = items[index];

      if (asLeft(item) && !blocked.has(item.id)) {
        removed.push(item.id);
        items = items.toSpliced(index, 1);
      } else {
        skipped.push({ id: entry.id, reason: undoSkipReason });
      }

      continue;
    }

    if (entry.change === "changed") {
      const item = items[index];

      if (!asLeft(item) || entry.before === undefined || entry.before.id !== entry.id) {
        skipped.push({ id: entry.id, reason: undoSkipReason });
        continue;
      }

      const before =
        item.kind === "row" && entry.before.kind === "row"
          ? { ...item, x: entry.before.x, y: entry.before.y }
          : entry.before;

      items = items.with(index, { ...before, rev: stamp });
      continue;
    }

    if (index !== -1 || entry.before?.id !== entry.id) {
      skipped.push({ id: entry.id, reason: undoSkipReason });
      continue;
    }

    restore.push({ index: entry.index, item: { ...entry.before, rev: stamp } });
  }

  const overflow = items.length + restore.length - MAX_CANVAS_ITEMS;

  if (overflow > 0)
    return refuse(
      `A canvas holds at most ${MAX_CANVAS_ITEMS} items. Remove ${overflow} other ${overflow === 1 ? "item" : "items"} before undoing this change.`,
    );

  for (const { index, item } of restore.toSorted((a, b) => a.index - b.index)) {
    items = items.toSpliced(Math.min(index, items.length), 0, item);
  }

  if (removed.length > 0) {
    const lookup = canvasLookup(canvas.items, book);

    for (const arrow of frozenArrows(items, removed, lookup)) {
      const index = items.findIndex((item) => item.id === arrow.id);
      items = items.with(index, { ...arrow, rev: stamp });
    }
  }

  const nextCanvas = items === canvas.items ? canvas : { ...canvas, items };

  return Result.succeed({
    canvas: nextCanvas,
    record: { ...record, undone: { revision: stamp, at, skipped } },
  });
}
