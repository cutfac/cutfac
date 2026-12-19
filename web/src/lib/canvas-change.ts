import { Option } from "effect";

import type { CanvasChangeRecord } from "../../../src/core/canvasChange.ts";
import type { PlanningCanvas } from "../../../src/core/planningCanvas.ts";
import type { Feedback } from "../../../src/core/schema.ts";

export interface CanvasChangeCounts {
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
  readonly skipped: number;
}

export interface CanvasChangeEvent {
  readonly kind: "apply" | "undo";
  readonly record: CanvasChangeRecord;
  readonly ids: readonly string[];
  readonly counts: CanvasChangeCounts;
}

interface ChangeMark {
  readonly revision: number;
  readonly undone: number | undefined;
}

export type CanvasChangeSeen = ReadonlyMap<string, ChangeMark>;

const markOf = (record: CanvasChangeRecord): ChangeMark => ({
  revision: record.revision,
  undone: record.undone?.revision,
});

export function canvasChangeCounts(record: CanvasChangeRecord): CanvasChangeCounts {
  const counts = { added: 0, changed: 0, removed: 0 };

  for (const entry of record.entries) counts[entry.change] += 1;

  return { ...counts, skipped: record.skipped.length };
}

export function canvasChangeIds(record: CanvasChangeRecord) {
  return record.entries.flatMap((entry) =>
    entry.change === "added" || entry.change === "changed" ? [entry.id] : [],
  );
}

function canvasUndoIds(record: CanvasChangeRecord) {
  const skipped = new Set(record.undone?.skipped.map((skip) => skip.id));

  return record.entries.flatMap((entry) =>
    entry.change !== "added" && !skipped.has(entry.id) ? [entry.id] : [],
  );
}

export function canvasChangeSkipped(record: CanvasChangeRecord) {
  return record.skipped.length + (record.undone?.skipped.length ?? 0);
}

function canvasChangeSeen(changes: readonly CanvasChangeRecord[] | undefined): CanvasChangeSeen {
  return new Map((changes ?? []).map((record) => [record.feedback, markOf(record)]));
}

function undoEvent(record: CanvasChangeRecord, skipped: number): CanvasChangeEvent {
  return {
    kind: "undo",
    record,
    ids: canvasUndoIds(record),
    counts: { added: 0, changed: 0, removed: 0, skipped },
  };
}

export interface CanvasChangeBatch {
  readonly seen: CanvasChangeSeen;
  readonly events: readonly CanvasChangeEvent[];
}

function canvasChangeEvents(
  seen: CanvasChangeSeen,
  changes: readonly CanvasChangeRecord[] | undefined,
): CanvasChangeBatch {
  const next = new Map<string, ChangeMark>();
  const events: CanvasChangeEvent[] = [];

  for (const record of changes ?? []) {
    const before = seen.get(record.feedback);

    next.set(record.feedback, markOf(record));

    if (before === undefined || before.revision !== record.revision) {
      if (record.undone === undefined)
        events.push({
          kind: "apply",
          record,
          ids: canvasChangeIds(record),
          counts: canvasChangeCounts(record),
        });
      else events.push(undoEvent(record, record.undone.skipped.length));

      continue;
    }

    if (before.undone === undefined && record.undone !== undefined)
      events.push(undoEvent(record, record.undone.skipped.length));
  }

  return { seen: next, events };
}

export type CanvasChangeSeenStore = Map<string, CanvasChangeSeen>;

/**
 * Diff an item's records against what this window has already shown for it. The first sight of a key
 * seeds the store and emits nothing; later calls, including after a remount, report new changes.
 */
export function canvasChangeSeenFor(
  store: CanvasChangeSeenStore,
  key: string,
  changes: readonly CanvasChangeRecord[] | undefined,
): CanvasChangeBatch {
  const seen = store.get(key);

  if (seen === undefined) {
    const seeded = canvasChangeSeen(changes);

    store.set(key, seeded);

    return { seen: seeded, events: [] };
  }

  const result = canvasChangeEvents(seen, changes);

  store.set(key, result.seen);

  return result;
}

export function latestCanvasChangeEvent(
  events: readonly CanvasChangeEvent[],
): Option.Option<CanvasChangeEvent> {
  return Option.fromUndefinedOr(events.at(-1));
}

export function pillOutdated(
  record: CanvasChangeRecord,
  feedback: readonly Feedback[],
  canvas: PlanningCanvas,
): boolean {
  const index = feedback.findIndex((entry) => entry.id === record.feedback);

  if (index !== -1 && index < feedback.length - 1) return true;

  const undone = record.undone?.revision;

  return canvas.items.some((item) => (item.rev ?? 0) > record.revision && item.rev !== undone);
}
