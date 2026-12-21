import { Effect, Result } from "effect";

import { syncRowBindings } from "./canvasFigureEdit.ts";
import { undoCanvasEdit } from "./canvasUndo.ts";
import { newUuid } from "./crypto.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { type IfMatch, checkMatch, checkOwner, ownerOf } from "./itemRevision.ts";
import { getItem } from "./items.ts";
import type { PlanVersion, Planning, PlanningChange } from "./planning.ts";
import { advanceRows, applyCanvasOps, canvasOf } from "./planningCanvas.ts";
import { loadPlanning, savePlanning } from "./planningFile.ts";
import { checkpoint, versionOf } from "./planningProduction.ts";
import { identifyShots } from "./planningResult.ts";
import { nowIso } from "./time.ts";

const invalid = (message: string) => new InvalidRequest({ message });

const conflict = () =>
  new Conflict({
    message: "The plan changed elsewhere. Open the latest version or save your edits separately.",
  });

/**
 * Apply one board change to the plan, in the planning lock; the plan afterwards and the token of
 * its bytes on disk. With `ifMatch`, the item and plan must still be the ones it names.
 */
export const changePlanningWithRevision = Effect.fn("planning.change")(
  function* (id: string, change: PlanningChange, ifMatch?: IfMatch) {
    const item = yield* getItem(id);
    const owner = ownerOf(item);
    yield* checkOwner(ifMatch, owner);
    const read = yield* loadPlanning(item);
    yield* checkMatch(ifMatch, "planning", owner, read.revision);
    const { book } = read;
    const write = (next: Planning) => savePlanning(item, syncRowBindings(book, next));

    if (change.kind === "canvas") {
      const canvas = canvasOf(book);
      const next = applyCanvasOps(canvas, change.ops, book.versions, (book.revision ?? 0) + 1);

      if (Result.isFailure(next))
        return yield* next.failure.conflict
          ? new Conflict({ message: next.failure.message })
          : invalid(next.failure.message);

      if (next.success === canvas) return read;

      return yield* write({ ...book, canvas: next.success });
    }

    if (change.kind === "canvas-undo") {
      const records = book.canvasChanges ?? [];
      const record = records.findLast((entry) => entry.feedback === change.feedback);

      if (record === undefined) return yield* invalid("Nothing to undo for that request.");

      const canvas = canvasOf(book);
      const undone = undoCanvasEdit(canvas, record, (book.revision ?? 0) + 1, yield* nowIso, book);

      if (Result.isFailure(undone))
        return yield* undone.failure.conflict
          ? new Conflict({ message: undone.failure.message })
          : invalid(undone.failure.message);

      if (undone.success.canvas === canvas && undone.success.record === record) return read;

      return yield* write({
        ...book,
        canvas: undone.success.canvas,
        canvasChanges: records.map((entry) => (entry === record ? undone.success.record : entry)),
      });
    }

    const forkRow = change.kind === "fork" ? change.row : undefined;

    if (change.kind === "fork" && forkRow !== undefined) {
      const existing = canvasOf(book).items.find((entry) => entry.id === forkRow.id);

      if (existing !== undefined) {
        const parent =
          existing.kind === "row"
            ? book.versions.find((entry) => entry.id === existing.version)?.parent
            : undefined;

        if (parent === change.base) return read;

        return yield* conflict();
      }
    }

    const version = yield* versionOf(book, change.base);

    const draft = book.drafts.find((d) => d.base === change.base);

    if (change.kind === "select") {
      if ((book.current ?? null) !== change.expected) return yield* conflict();

      if (draft === undefined || draft.value.kind === "ideas")
        return yield* write({ ...book, current: version.id });
    }

    if (change.kind === "fork" || change.kind === "select") {
      if (forkRow !== undefined && version.value.kind !== "board")
        return yield* invalid("Choose a storyboard version to fork into a row.");

      const source = change.kind === "fork" ? change.value : version.value;

      if (source.kind !== version.value.kind)
        return yield* invalid("Choose the same kind of version.");
      const key = yield* newUuid;

      const value =
        source.kind === "board" ? { ...source, plan: identifyShots(source.plan, key) } : source;

      const copy: PlanVersion = {
        ...version,
        id: key,
        manual: true,
        origin: change.kind === "fork" && forkRow !== undefined ? "duplicate" : "copy",
        parent: version.id,
        at: yield* nowIso,
        value,
      };

      if (change.kind === "fork" && forkRow !== undefined) {
        const placed = applyCanvasOps(
          canvasOf(book),
          [{ op: "add", item: { kind: "row", ...forkRow, version: copy.id } }],
          [...book.versions, copy],
          (book.revision ?? 0) + 1,
        );

        if (Result.isFailure(placed))
          return yield* invalid("A canvas holds at most 400 items. Remove some first.");

        return yield* write({
          ...book,
          versions: [...book.versions, copy],
          canvas: placed.success,
        });
      }

      return yield* write({
        ...book,
        versions: [...book.versions, copy],
        ...(change.kind === "select" && { current: key }),
        ...(change.kind === "select" &&
          version.value.kind === "board" &&
          book.canvas !== undefined && { canvas: advanceRows(book.canvas, version.id, key) }),
      });
    }

    if ((draft?.token ?? null) !== change.expected) return yield* conflict();
    const drafts = book.drafts.filter((d) => d.base !== change.base);

    if (change.kind === "discard") return yield* write({ ...book, drafts });

    if (change.kind === "checkpoint") {
      const saved = yield* checkpoint(book, version);

      return yield* savePlanning(item, saved.book);
    }

    const { value } = change;

    if (value.kind !== version.value.kind)
      return yield* invalid("This draft belongs to another planning stage.");

    if (value.kind === "ideas" && version.value.kind === "ideas") {
      const { ideas } = version.value;

      if (
        value.selected.some((i) => i >= ideas.length) ||
        new Set(value.selected).size !== value.selected.length
      )
        return yield* invalid("Select existing ideas only.");
    }

    const token = yield* newUuid;

    const ready =
      value.kind === "board" ? { ...value, plan: identifyShots(value.plan, token) } : value;

    return yield* write({
      ...book,
      drafts: [...drafts, { base: change.base, token, value: ready }],
    });
  },
  (effect, id) => withItemLock("planning", { id }, effect),
);

export const changePlanning = Effect.fn("planning.changeBook")(function* (
  id: string,
  change: PlanningChange,
  ifMatch?: IfMatch,
) {
  return (yield* changePlanningWithRevision(id, change, ifMatch)).book;
});
