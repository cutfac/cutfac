import { Result, Schema } from "effect";

import { NOTE_HEIGHT, NOTE_WIDTH } from "./canvasLayout.ts";
import { slugify } from "./fileName.ts";
import {
  CanvasCoordinate,
  CanvasId,
  CanvasItem,
  MAX_CANVAS_ITEMS,
  NoteHeight,
  NoteText,
  NoteWidth,
  type CanvasRefusal,
  type PlanningCanvas,
} from "./planningCanvas.ts";
import { describe } from "./schemaFields.ts";
import { SketchShot } from "./storyboard.ts";

const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What the board sends: the canvas items the user selected. Empty means the whole canvas. */
export const CanvasTarget = Schema.Struct({
  selected: Schema.Array(CanvasId).check(
    Schema.isMaxLength(MAX_CANVAS_ITEMS),
    Schema.makeFilter((ids) => new Set(ids).size === ids.length || "Select each canvas item once"),
  ),
});

export type CanvasTarget = typeof CanvasTarget.Type;

/** What a request stores: the selection and the planning revision the user saw when sending it. */
export const CanvasRequest = Schema.Struct({ ...CanvasTarget.fields, revision });

export type CanvasRequest = typeof CanvasRequest.Type;

const cutText = Schema.Struct({
  visual: Schema.optionalKey(SketchShot.fields.visual),
  line: Schema.optionalKey(SketchShot.fields.line),
  purpose: Schema.optionalKey(SketchShot.fields.purpose),
  seconds: Schema.optionalKey(SketchShot.fields.seconds),
});

export const CanvasEditOp = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("add"),
    note: Schema.Struct({
      x: CanvasCoordinate,
      y: CanvasCoordinate,
      text: NoteText,
      w: Schema.optionalKey(NoteWidth),
      h: Schema.optionalKey(NoteHeight),
    }),
  }).annotate(describe("add a note, for example a label over a group")),
  Schema.Struct({
    op: Schema.Literal("move"),
    id: CanvasId,
    x: CanvasCoordinate,
    y: CanvasCoordinate,
  }).annotate(describe("move an item so its top-left corner is at x, y")),
  Schema.Struct({
    op: Schema.Literal("resize"),
    id: CanvasId,
    w: NoteWidth,
    h: NoteHeight,
  }).annotate(describe("resize a note")),
  Schema.Struct({ op: Schema.Literal("write"), id: CanvasId, text: NoteText }).annotate(
    describe("replace a note's text"),
  ),
  Schema.Struct({ op: Schema.Literal("cut"), id: CanvasId, ...cutText.fields }).annotate(
    describe("rewrite a loose cut's visual, line, purpose or seconds"),
  ),
  Schema.Struct({ op: Schema.Literal("remove"), id: CanvasId }).annotate(
    describe("remove a note, reference or loose cut from the canvas"),
  ),
]);

export type CanvasEditOp = typeof CanvasEditOp.Type;

export const CanvasEdit = Schema.Struct({
  ops: Schema.NonEmptyArray(CanvasEditOp).check(Schema.isMaxLength(MAX_CANVAS_ITEMS)),
});

export type CanvasEdit = typeof CanvasEdit.Type;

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

const undoSkipReason = "changed after the agent's change";

function validate(
  canvas: PlanningCanvas,
  request: CanvasRequest,
  edit: CanvasEdit,
  addIds: ReadonlyMap<number, string>,
): Result.Result<void, CanvasRefusal> {
  const byId = new Map(canvas.items.map((item) => [item.id, item]));
  const selected = new Set(request.selected);
  const added = new Set<string>();

  for (const [index, op] of edit.ops.entries()) {
    if (op.op === "add") {
      const id = addIds.get(index);

      if (id !== undefined) added.add(id);
      continue;
    }

    const existing = byId.get(op.id);
    const kind = existing?.kind ?? (added.has(op.id) ? "note" : undefined);

    if (kind === undefined)
      return refuse(
        `Canvas item ${op.id} does not exist. Read the canvas layout and use an existing item id.`,
      );

    if (selected.size > 0 && !selected.has(op.id))
      return refuse(
        `Only change the selected items (${request.selected.join(", ")}). Add a note instead of changing ${op.id}.`,
      );

    if ((op.op === "resize" || op.op === "write") && kind !== "note")
      return refuse(
        `Canvas item ${op.id} is a ${kind}, not a note. Only notes can be ${op.op === "resize" ? "resized" : "rewritten"}; add a note instead.`,
      );

    if (op.op === "cut" && kind !== "cut")
      return refuse(
        `Canvas item ${op.id} is a ${kind}, not a loose cut. Only loose cuts can be edited with cut; change a storyboard row by forking or revising its version.`,
      );

    if (op.op === "remove" && kind === "row")
      return refuse(
        `Storyboard row ${op.id} cannot be removed from the canvas. Remove notes, references or loose cuts instead.`,
      );
  }

  return Result.succeed(undefined);
}

function nextNoteId(feedback: string, taken: Set<string>): string {
  const prefix = `${slugify(feedback)}-note-`;
  let n = 1;

  while (taken.has(`${prefix}${n}`)) n += 1;

  return `${prefix}${n}`;
}

function cutPatch(op: Extract<CanvasEditOp, { op: "cut" }>) {
  return {
    ...(op.visual !== undefined && { visual: op.visual }),
    ...(op.line !== undefined && { line: op.line }),
    ...(op.purpose !== undefined && { purpose: op.purpose }),
    ...(op.seconds !== undefined && { seconds: op.seconds }),
  };
}

function sameCut(op: Extract<CanvasEditOp, { op: "cut" }>, shot: CanvasItem & { kind: "cut" }) {
  return (
    (op.visual === undefined || shot.shot.visual === op.visual) &&
    (op.line === undefined || shot.shot.line === op.line) &&
    (op.purpose === undefined || shot.shot.purpose === op.purpose) &&
    (op.seconds === undefined || shot.shot.seconds === op.seconds)
  );
}

/**
 * Validate and apply an agent's canvas edit in one step. Refuses unknown ids, ops on items outside a
 * non-empty selection (adds are always allowed), ops on the wrong kind and more than 400 items. Skips
 * ops on items changed after the request (`rev > request.revision`) and reports them.
 */
export function applyCanvasEdit(
  input: CanvasEditInput,
): Result.Result<CanvasEditOutput, CanvasRefusal> {
  const { canvas, request, edit, feedback, stamp, at } = input;
  const addIds = new Map<number, string>();
  const plannedTaken = new Set(canvas.items.map((item) => item.id));

  for (const [index, op] of edit.ops.entries()) {
    if (op.op !== "add") continue;

    const id = nextNoteId(feedback, plannedTaken);

    plannedTaken.add(id);
    addIds.set(index, id);
  }

  const checked = validate(canvas, request, edit, addIds);

  if (Result.isFailure(checked)) return Result.fail(checked.failure);
  const byId = new Map(canvas.items.map((item) => [item.id, item]));
  const originalIndex = new Map(canvas.items.map((item, index) => [item.id, index]));
  const skipped: CanvasSkip[] = [];
  const stale = new Set<string>();

  for (const op of edit.ops) {
    if (op.op === "add") continue;

    if ((byId.get(op.id)?.rev ?? 0) > request.revision && !stale.has(op.id)) {
      stale.add(op.id);
      skipped.push({ id: op.id, reason: staleReason });
    }
  }

  let finalCount = canvas.items.length;
  const present = new Set(canvas.items.map((item) => item.id));

  for (const [index, op] of edit.ops.entries()) {
    if (op.op === "add") {
      const id = addIds.get(index);

      if (id !== undefined) {
        present.add(id);
        finalCount += 1;
      }

      continue;
    }

    if (stale.has(op.id)) continue;

    if (op.op === "remove" && present.has(op.id)) {
      present.delete(op.id);
      finalCount -= 1;
    }
  }

  if (finalCount > MAX_CANVAS_ITEMS)
    return refuse("A canvas holds at most 400 items. Remove some items before adding notes.");

  const items = [...canvas.items];
  const entries: CanvasChangeEntry[] = [];

  const findEntry = (id: string) => entries.findIndex((entry) => entry.id === id);

  const recordChanged = (target: CanvasItem) => {
    if (findEntry(target.id) !== -1) return;

    entries.push({
      id: target.id,
      change: "changed",
      index: originalIndex.get(target.id) ?? 0,
      before: byId.get(target.id) ?? target,
    });
  };

  const recordRemoved = (target: CanvasItem) => {
    const entryIndex = findEntry(target.id);
    const existing = entryIndex === -1 ? undefined : entries[entryIndex];

    if (existing?.change === "changed") {
      entries[entryIndex] = { ...existing, change: "removed" };

      return;
    }

    if (existing?.change === "added") {
      entries.splice(entryIndex, 1);

      return;
    }

    entries.push({
      id: target.id,
      change: "removed",
      index: originalIndex.get(target.id) ?? 0,
      before: byId.get(target.id) ?? target,
    });
  };

  for (const [opIndex, op] of edit.ops.entries()) {
    if (op.op === "add") {
      const id = addIds.get(opIndex);

      if (id === undefined) continue;

      const note: CanvasItem = {
        id,
        kind: "note",
        x: op.note.x,
        y: op.note.y,
        text: op.note.text,
        ...(op.note.w !== undefined && { w: op.note.w }),
        ...(op.note.h !== undefined && { h: op.note.h }),
        rev: stamp,
      };

      entries.push({ id, change: "added", index: items.length });
      items.push(note);
      continue;
    }

    if (stale.has(op.id)) continue;
    const index = items.findIndex((item) => item.id === op.id);
    const target = items[index];

    if (target === undefined) continue;

    switch (op.op) {
      case "move": {
        if (target.x === op.x && target.y === op.y) continue;
        recordChanged(target);
        items[index] = { ...target, x: op.x, y: op.y, rev: stamp };
        break;
      }

      case "resize": {
        if (
          target.kind !== "note" ||
          ((target.w ?? NOTE_WIDTH) === op.w && (target.h ?? NOTE_HEIGHT) === op.h)
        )
          continue;
        recordChanged(target);
        items[index] = { ...target, w: op.w, h: op.h, rev: stamp };
        break;
      }

      case "write": {
        if (target.kind !== "note" || target.text === op.text) continue;
        recordChanged(target);
        items[index] = { ...target, text: op.text, rev: stamp };
        break;
      }

      case "cut": {
        if (target.kind !== "cut" || sameCut(op, target)) continue;
        recordChanged(target);
        items[index] = { ...target, shot: { ...target.shot, ...cutPatch(op) }, rev: stamp };
        break;
      }

      case "remove": {
        recordRemoved(target);
        items.splice(index, 1);
        break;
      }
    }
  }

  const nextCanvas = entries.length === 0 ? canvas : { ...canvas, items };

  const record: CanvasChangeRecord = {
    feedback,
    revision: stamp,
    at,
    ops: edit.ops,
    entries,
    skipped,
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

/**
 * Put the items a recorded change touched back the way they were. Items changed after the change
 * (`rev !== record.revision`) are skipped and reported. Returns the record marked undone.
 */
export function undoCanvasEdit(
  canvas: PlanningCanvas,
  record: CanvasChangeRecord,
  stamp: number,
  at: string,
): Result.Result<{ canvas: PlanningCanvas; record: CanvasChangeRecord }, CanvasRefusal> {
  if (record.undone !== undefined) return Result.succeed({ canvas, record });

  let items: ReadonlyArray<CanvasItem> = canvas.items;
  const skipped: CanvasSkip[] = [];
  const restore: Array<{ index: number; item: CanvasItem }> = [];
  const taken = new Set(canvas.items.map((item) => item.id));

  for (const entry of record.entries) {
    const index = items.findIndex((item) => item.id === entry.id);

    if (entry.change === "added") {
      const item = items[index];

      if (item !== undefined && item.rev === record.revision) {
        items = items.toSpliced(index, 1);
        taken.delete(entry.id);
      } else {
        skipped.push({ id: entry.id, reason: undoSkipReason });
      }

      continue;
    }

    if (entry.change === "changed") {
      const item = items[index];

      if (
        item?.rev !== record.revision ||
        entry.before === undefined ||
        entry.before.id !== entry.id
      ) {
        skipped.push({ id: entry.id, reason: undoSkipReason });
        continue;
      }

      items = items.with(index, { ...entry.before, rev: stamp });
      continue;
    }

    if (index !== -1 || entry.before?.id !== entry.id || taken.has(entry.before.id)) {
      skipped.push({ id: entry.id, reason: undoSkipReason });
      continue;
    }

    taken.add(entry.before.id);
    restore.push({ index: entry.index, item: { ...entry.before, rev: stamp } });
  }

  const overflow = items.length + restore.length - MAX_CANVAS_ITEMS;

  if (overflow > 0)
    return refuse(
      `The canvas holds at most 400 items. Remove ${overflow} ${overflow === 1 ? "item" : "items"} before undoing this change.`,
    );

  for (const { index, item } of restore.toSorted((a, b) => a.index - b.index)) {
    items = items.toSpliced(Math.min(index, items.length), 0, item);
  }

  const nextCanvas = items === canvas.items ? canvas : { ...canvas, items };

  return Result.succeed({
    canvas: nextCanvas,
    record: { ...record, undone: { revision: stamp, at, skipped } },
  });
}
