import { Option } from "effect";

import type { CanvasChangeRecord } from "../../../src/core/canvasChange.ts";
import type { Planning } from "../../../src/core/planning.ts";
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

const duplicateNoteReason = "a note with this text is already on the canvas";

export function skippedCounts(record: Pick<CanvasChangeRecord, "skipped">) {
  let repeated = 0;

  for (const skip of record.skipped) {
    if (skip.reason === duplicateNoteReason || skip.reason === "already on the canvas")
      repeated += 1;
  }

  return { stale: record.skipped.length - repeated, repeated };
}

export interface PillSnapshot {
  readonly current: string | undefined;
  readonly drafts: ReadonlyArray<{ readonly base: string; readonly value: string }>;
  readonly versions: ReadonlyArray<string>;
}

export function pillSnapshot(book: Planning): PillSnapshot {
  return {
    current: book.current,
    drafts: book.drafts.map((draft) => ({
      base: draft.base,
      value: JSON.stringify(draft.value),
    })),
    versions: book.versions.map((version) => version.id),
  };
}

function sameRequestCurrent(
  book: Planning,
  snapshot: PillSnapshot,
  record: CanvasChangeRecord,
): string | undefined {
  const current = book.current;

  if (current === undefined || current === snapshot.current) return undefined;

  if (snapshot.versions.includes(current)) return undefined;

  const version = book.versions.find((entry) => entry.id === current);

  return version?.feedbackId === record.feedback ? current : undefined;
}

export function advanceSnapshot(
  snapshot: PillSnapshot,
  record: CanvasChangeRecord,
  book: Planning,
): PillSnapshot {
  const known = new Set(snapshot.versions);

  const added = book.versions.flatMap((version) =>
    !known.has(version.id) && version.feedbackId === record.feedback ? [version.id] : [],
  );

  const advanced = sameRequestCurrent(book, snapshot, record);

  if (added.length === 0 && advanced === undefined) return snapshot;

  return {
    ...snapshot,
    current: advanced ?? snapshot.current,
    versions: [...snapshot.versions, ...added],
  };
}

function draftsChanged(before: PillSnapshot["drafts"], after: Planning["drafts"]): boolean {
  if (before.length !== after.length) return true;
  const saved = new Map(before.map((draft) => [draft.base, draft.value]));

  return after.some((draft) => saved.get(draft.base) !== JSON.stringify(draft.value));
}

export interface PillOutdatedContext {
  readonly book: Planning;
  readonly snapshot: PillSnapshot;
  readonly userEdited: boolean;
}

export function pillOutdated(
  record: CanvasChangeRecord,
  feedback: readonly Feedback[],
  canvas: PlanningCanvas,
  { book, snapshot, userEdited }: PillOutdatedContext,
): boolean {
  if (userEdited) return true;

  if (book.current !== snapshot.current && sameRequestCurrent(book, snapshot, record) === undefined)
    return true;

  if (draftsChanged(snapshot.drafts, book.drafts)) return true;

  const known = new Set(snapshot.versions);

  if (
    book.versions.some(
      (version) => !known.has(version.id) && version.feedbackId !== record.feedback,
    )
  )
    return true;

  const index = feedback.findIndex((entry) => entry.id === record.feedback);

  if (index !== -1 && feedback.slice(index + 1).some((entry) => entry.at > record.at)) return true;

  const undone = record.undone?.revision;
  const versionFeedback = new Map(book.versions.map((version) => [version.id, version.feedbackId]));

  const followUp = canvas.items.reduce<number | undefined>((lowest, item) => {
    if (item.kind !== "row" || versionFeedback.get(item.version) !== record.feedback) return lowest;

    const rev = item.rev ?? 0;

    if (rev <= record.revision) return lowest;

    return lowest === undefined || rev < lowest ? rev : lowest;
  }, undefined);

  return canvas.items.some((item) => {
    const rev = item.rev ?? 0;

    return rev > record.revision && rev !== undone && rev !== followUp;
  });
}
