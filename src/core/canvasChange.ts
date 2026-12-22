import { Result, Schema } from "effect";

import { CanvasEditOp, type CanvasEdit } from "./canvasEditOps.ts";
import { CanvasFigure, isFigure } from "./canvasFigure.ts";
import {
  addFigure,
  editFigure,
  frozenArrows,
  matchesFigure,
  resolvedFigure,
  syncRowBindings,
} from "./canvasFigureEdit.ts";
import { blockedRemovals, canvasFingerprint } from "./canvasFingerprint.ts";
import { canvasLookup, NOTE_HEIGHT, NOTE_WIDTH } from "./canvasLayout.ts";
import type { BindLookup } from "./figureModel.ts";
import { slugify } from "./fileName.ts";
import type { Planning } from "./planning.ts";
import {
  CanvasId,
  CanvasItem,
  MAX_CANVAS_ITEMS,
  NoteHeight,
  NOTE_MAX,
  NOTE_MIN,
  NoteWidth,
  type CanvasRefusal,
  type PlanningCanvas,
} from "./planningCanvas.ts";

export { CanvasEdit, CanvasEditOp } from "./canvasEditOps.ts";

const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What the board sends: the canvas items the user selected. Empty means the whole canvas. */
export const CanvasTarget = Schema.Struct({
  selected: Schema.Array(CanvasId).check(
    Schema.isMaxLength(MAX_CANVAS_ITEMS),
    Schema.makeFilter((ids) => new Set(ids).size === ids.length || "Select each canvas item once"),
  ),
});

export type CanvasTarget = typeof CanvasTarget.Type;

const Fingerprints = Schema.Record(CanvasId, Schema.String);

/**
 * What a request stores: the selection, the planning revision the user saw when sending it, and
 * the fingerprint of each item it may change as it was then. An item changed since if its revision
 * is newer or its fingerprint differs, which a restore that moved the revision back still shows.
 * Requests from before fingerprints compare revisions only.
 */
export const CanvasRequest = Schema.Struct({
  ...CanvasTarget.fields,
  revision,
  fingerprints: Schema.optionalKey(Fingerprints),
});

export type CanvasRequest = typeof CanvasRequest.Type;

export const CanvasSkip = Schema.Struct({ id: CanvasId, reason: Schema.String });

export type CanvasSkip = typeof CanvasSkip.Type;

/** One item an agent change touched, with what it was before so the change can be undone. */
export const CanvasChangeEntry = Schema.Struct({
  id: CanvasId,
  change: Schema.Literals(["added", "changed", "removed"]),
  index: revision,
  before: Schema.optionalKey(CanvasItem),
});

export type CanvasChangeEntry = typeof CanvasChangeEntry.Type;

export const CanvasChangeRecord = Schema.Struct({
  feedback: Schema.NonEmptyString,
  revision,
  at: Schema.String,
  ops: Schema.Array(CanvasEditOp),
  entries: Schema.Array(CanvasChangeEntry),
  skipped: Schema.Array(CanvasSkip),
  /** Each added or changed item as the change left it, for undo to tell whether it moved on. */
  fingerprints: Schema.optionalKey(Fingerprints),
  undone: Schema.optionalKey(
    Schema.Struct({ revision, at: Schema.String, skipped: Schema.Array(CanvasSkip) }),
  ),
});

export type CanvasChangeRecord = typeof CanvasChangeRecord.Type;

export const MAX_CANVAS_CHANGES = 10;

/** What an agent's canvas change did, returned to the agent. */
export const CanvasApplied = Schema.Struct({
  changed: Schema.Array(CanvasId),
  added: Schema.Array(CanvasId),
  removed: Schema.Array(CanvasId),
  skipped: Schema.Array(CanvasSkip),
  replay: Schema.Boolean,
});

export type CanvasApplied = typeof CanvasApplied.Type;

export interface CanvasEditInput {
  readonly canvas: PlanningCanvas;
  readonly book?: Planning;
  readonly request: CanvasRequest;
  readonly edit: CanvasEdit;
  readonly feedback: string;
  /** The planning revision this change is written at; touched and added items get it as `rev`. */
  readonly stamp: number;
  readonly at: string;
}

export interface CanvasEditOutput {
  readonly canvas: PlanningCanvas;
  readonly record: CanvasChangeRecord;
  readonly applied: CanvasApplied;
}

const refuse = (message: string) => Result.fail({ conflict: false, message });

const staleReason = "changed on the board after the request";

const duplicateNoteReason = "a note with this text is already on the canvas";

const sameItem = Schema.toEquivalence(CanvasItem);

const validFigure = Schema.is(CanvasFigure);

const validNoteWidth = Schema.is(NoteWidth);

const validNoteHeight = Schema.is(NoteHeight);

function updateItem(
  target: CanvasItem,
  op: Exclude<CanvasEditOp, { op: "add" | "remove" }>,
  lookup: BindLookup,
): Result.Result<CanvasItem, CanvasRefusal> {
  if (op.op === "cut") {
    if (target.kind !== "cut")
      return refuse(
        `Canvas item ${op.id} is a ${target.kind}, not a loose cut. Change a storyboard row by revising its version.`,
      );
    const { op: _, id: __, ...patch } = op;

    return Result.succeed({ ...target, shot: { ...target.shot, ...patch } });
  }

  if (isFigure(target)) return editFigure(target, op, lookup);

  if (op.op === "move") return Result.succeed({ ...target, x: op.x, y: op.y });

  if (op.op === "connect" || op.op === "style")
    return refuse(
      `Use ${op.op} on ${op.op === "connect" ? "an arrow or line" : "a figure"}, not ${op.id}.`,
    );

  if (target.kind !== "note")
    return refuse(
      `Canvas item ${op.id} is a ${target.kind}, not a note or figure that can be ${op.op === "resize" ? "resized" : "rewritten"}.`,
    );

  if (op.op === "write") return Result.succeed({ ...target, text: op.text });

  if (!validNoteWidth(op.w) || !validNoteHeight(op.h))
    return refuse(
      `Resize a note with w ${NOTE_MIN.w}–${NOTE_MAX.w} and h ${NOTE_MIN.h}–${NOTE_MAX.h}.`,
    );

  if ((target.w ?? NOTE_WIDTH) === op.w && (target.h ?? NOTE_HEIGHT) === op.h)
    return Result.succeed(target);

  return Result.succeed({ ...target, w: op.w, h: op.h });
}

function nextId(feedback: string, kind: "note" | "figure", taken: ReadonlySet<string>): string {
  const prefix = `${slugify(feedback)}-${kind}-`;
  let n = 1;

  while (taken.has(`${prefix}${n}`)) n += 1;

  return `${prefix}${n}`;
}

/** Stage the whole edit against a working copy. Only a successful batch leaves this function. */
export function applyCanvasEdit(
  input: CanvasEditInput,
): Result.Result<CanvasEditOutput, CanvasRefusal> {
  const { canvas, request, edit, feedback, stamp, at } = input;
  const byId = new Map(canvas.items.map((item) => [item.id, item]));
  const originalIndex = new Map(canvas.items.map((item, index) => [item.id, index]));
  const selected = new Set(request.selected);
  const taken = new Set(byId.keys());
  const seen = request.fingerprints;

  const stale = (id: string) => {
    const item = byId.get(id);

    if (item === undefined) return false;

    return (
      (item.rev ?? 0) > request.revision ||
      (seen !== undefined && seen[id] !== canvasFingerprint(item))
    );
  };

  const gone = (id: string) => seen?.[id] !== undefined && !byId.has(id);

  const blocked = blockedRemovals(canvas.items, (arrow) => stale(arrow.id));

  const staleOp = (op: Exclude<CanvasEditOp, { op: "add" }>) =>
    stale(op.id) || (op.op === "remove" && blocked.has(op.id));

  const removedNotes = new Set(
    edit.ops.flatMap((op) =>
      op.op === "remove" && !staleOp(op) && byId.get(op.id)?.kind === "note" ? [op.id] : [],
    ),
  );

  const noteByText = new Map<string, string>();

  for (const item of canvas.items) {
    if (item.kind !== "note" || removedNotes.has(item.id)) continue;

    const text = item.text.trim();

    if (!noteByText.has(text)) noteByText.set(text, item.id);
  }

  const items = [...canvas.items];
  const lookup = canvasLookup(items, input.book);
  const changes = new Map<string, CanvasChangeEntry>();
  const skipped: CanvasSkip[] = [];
  const reportedStale = new Set<string>();

  const skipStale = (id: string) => {
    if (!reportedStale.has(id)) skipped.push({ id, reason: staleReason });
    reportedStale.add(id);
  };

  const insert = (item: CanvasItem) => {
    taken.add(item.id);
    changes.set(item.id, { id: item.id, change: "added", index: items.length });
    items.push({ ...item, rev: stamp });
  };

  const remember = (id: string, change: "changed" | "removed") => {
    const before = byId.get(id);

    if (before === undefined) {
      if (change === "removed") changes.delete(id);

      return;
    }

    changes.set(id, { id, change, index: originalIndex.get(id) ?? 0, before });
  };

  const replace = (item: CanvasItem) => {
    const index = items.findIndex((entry) => entry.id === item.id);
    const current = items[index];

    if (current === undefined || sameItem({ ...current, rev: 0 }, { ...item, rev: 0 })) return;
    remember(item.id, "changed");
    items[index] = { ...item, rev: stamp };
  };

  for (const op of edit.ops) {
    if (op.op === "add") {
      if ("note" in op) {
        const text = op.note.text.trim();
        const existing = noteByText.get(text);

        if (existing !== undefined) {
          skipped.push({ id: existing, reason: duplicateNoteReason });
          continue;
        }

        const id = nextId(feedback, "note", taken);
        noteByText.set(text, id);
        insert({ ...op.note, id, kind: "note" });
        continue;
      }

      const id = op.figure.id ?? nextId(feedback, "figure", taken);
      const added = addFigure(id, op.figure, lookup);

      if (Result.isFailure(added)) return Result.fail(added.failure);

      if (taken.has(id)) {
        const existing = items.find((item) => item.id === id);

        if (
          existing === undefined ||
          !isFigure(existing) ||
          !matchesFigure(existing, added.success)
        )
          return refuse(
            `Canvas id ${id} is already taken. Choose a new id or edit the existing item.`,
          );

        skipped.push({ id, reason: "already on the canvas" });
        continue;
      }

      insert(added.success);
      continue;
    }

    const index = items.findIndex((item) => item.id === op.id);
    const target = items[index];

    if (target === undefined) {
      if (taken.has(op.id)) continue;

      if (gone(op.id)) {
        skipStale(op.id);
        continue;
      }

      return refuse(
        `Canvas item ${op.id} does not exist. Read the canvas layout and use an existing item id.`,
      );
    }

    if (selected.size > 0 && !selected.has(op.id) && byId.has(op.id))
      return refuse(
        `Only change the selected items (${request.selected.join(", ")}). Add a note instead of changing ${op.id}.`,
      );

    if (staleOp(op)) {
      skipStale(op.id);
      continue;
    }

    if (op.op === "remove") {
      if (target.kind === "row")
        return refuse(`Storyboard row ${op.id} cannot be removed from the canvas.`);

      if (target.kind === "note") {
        const entry = [...noteByText].find(([, noteId]) => noteId === op.id);

        if (entry !== undefined) noteByText.delete(entry[0]);
      }

      for (const arrow of frozenArrows(items, [op.id], lookup)) replace(arrow);
      remember(target.id, "removed");
      items.splice(index, 1);
      continue;
    }

    const next = updateItem(target, op, lookup);

    if (Result.isFailure(next)) return Result.fail(next.failure);
    replace(next.success);
  }

  if (items.length > MAX_CANVAS_ITEMS)
    return refuse(
      `A canvas holds at most ${MAX_CANVAS_ITEMS} items. Remove some before adding more.`,
    );

  for (const [index, item] of items.entries()) {
    if (!changes.has(item.id) || !isFigure(item)) continue;
    const final = item.kind === "arrow" ? { ...resolvedFigure(item, lookup), rev: stamp } : item;

    if (!validFigure(final))
      return refuse(`Figure ${item.id} exceeds the canvas limits. Move its ends closer together.`);
    items[index] = final;
  }

  const entries = [...changes.values()];
  const staged = entries.length === 0 ? canvas : { ...canvas, items };

  const nextCanvas =
    input.book === undefined
      ? staged
      : (syncRowBindings(input.book, { ...input.book, canvas: staged }).canvas ?? staged);

  const left = new Map(nextCanvas.items.map((item) => [item.id, item]));

  const fingerprints = Object.fromEntries(
    entries.flatMap((entry) => {
      const item = entry.change === "removed" ? undefined : left.get(entry.id);

      return item === undefined ? [] : [[entry.id, canvasFingerprint(item)]];
    }),
  );

  const record: CanvasChangeRecord = {
    feedback,
    revision: stamp,
    at,
    ops: edit.ops,
    entries,
    skipped,
    fingerprints,
  };

  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  for (const entry of entries) {
    if (entry.change === "changed") changed.push(entry.id);
    else if (entry.change === "added") added.push(entry.id);
    else removed.push(entry.id);
  }

  const applied: CanvasApplied = { changed, added, removed, skipped, replay: false };

  return Result.succeed({ canvas: nextCanvas, record, applied });
}
