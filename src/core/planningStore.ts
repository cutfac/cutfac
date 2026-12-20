import { Effect, Option, Result, Schema } from "effect";

import type { CanvasEdit, CanvasRequest } from "./canvasChange.ts";
import { applyAgentCanvas, editCanvasOf } from "./canvasEdit.ts";
import { syncRowBindings } from "./canvasFigureEdit.ts";
import { placeAlternatives } from "./canvasPlace.ts";
import { undoCanvasEdit } from "./canvasUndo.ts";
import { newUuid } from "./crypto.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { findFeedback, getItem, type Item } from "./items.ts";
import {
  asVersion,
  latestVersion,
  type PlanVersion,
  type Planning,
  type PlanningChange,
} from "./planning.ts";
import {
  advanceRows,
  applyCanvasOps,
  canvasOf,
  derivedRows,
  placeRows,
  workingRow,
} from "./planningCanvas.ts";
import { planningDetail, readPlanning, writePlanning } from "./planningFile.ts";
import { checkpoint, versionOf } from "./planningProduction.ts";
import {
  identifyShots,
  isPlanning,
  planningResult,
  plansFrom,
  PlanValue,
  type PlanningResult,
} from "./planningResult.ts";
import type { Feedback } from "./schema.ts";
import {
  type CheckedArtwork,
  checkBoard,
  colorBoard,
  publishArtwork,
  stageArtwork,
} from "./styleFrameStore.ts";
import { nowIso } from "./time.ts";

export { planningDetail, readPlanning, writePlanning };

export { freezeProduction, preparePlanning } from "./planningProduction.ts";

const invalid = (message: string) => new InvalidRequest({ message });

const conflict = () =>
  new Conflict({
    message: "The plan changed elsewhere. Open the latest version or save your edits separately.",
  });

export const changePlanning = Effect.fn("planning.change")(
  function* (id: string, change: PlanningChange) {
    const item = yield* getItem(id);
    const book = yield* readPlanning(item);
    const write = (next: Planning) => writePlanning(item, syncRowBindings(book, next));

    if (change.kind === "canvas") {
      const canvas = canvasOf(book);
      const next = applyCanvasOps(canvas, change.ops, book.versions, (book.revision ?? 0) + 1);

      if (Result.isFailure(next))
        return yield* next.failure.conflict
          ? new Conflict({ message: next.failure.message })
          : invalid(next.failure.message);

      if (next.success === canvas) return book;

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

      if (undone.success.canvas === canvas && undone.success.record === record) return book;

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

        if (parent === change.base) return book;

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

      return yield* writePlanning(item, saved.book);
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

const sameValue = Schema.toEquivalence(PlanValue);

const NO_ARTWORK: CheckedArtwork = new Map();

const probeArtwork = (item: Item, entry: Feedback, result: PlanningResult) =>
  "frames" in result && entry.storyboard?.styleFrames === true
    ? Effect.map(
        checkBoard(item, entry.id, entry.storyboard, result.frames),
        (board) => board.artwork,
      )
    : Effect.succeed(NO_ARTWORK);

/** An agent's canvas edit to save in the same planning write as its planning result. */
export interface CanvasChange {
  readonly request: CanvasRequest;
  readonly edit: CanvasEdit;
}

const recordPlanning = (save: boolean) =>
  Effect.fn(save ? "planning.record" : "planning.check")(
    function* (
      id: string,
      feedbackId: string,
      result: PlanningResult,
      artwork: CheckedArtwork,
      change?: CanvasChange,
    ) {
      const item = yield* getItem(id);
      const entry = yield* findFeedback(item, feedbackId);

      const board =
        "frames" in result && entry.storyboard?.styleFrames === true
          ? yield* colorBoard(item, feedbackId, entry.storyboard, result.frames, artwork)
          : undefined;

      const works: readonly PlanValue[] =
        board === undefined ? plansFrom(entry, result) : [{ kind: "board", plan: board.plan }];

      if (works.length === 0)
        return yield* invalid(
          "The result does not match this planning request. Only change the requested shots.",
        );

      const saved = yield* readPlanning(item);

      const { book, applied } =
        change === undefined
          ? { book: saved, applied: undefined }
          : yield* editCanvasOf(saved, item, feedbackId, change.request, change.edit);

      const existing = book.versions.filter((v) => v.feedbackId === entry.id && v.manual !== true);
      const parent = entry.storyboard?.parent ?? entry.creative?.parent;

      const base =
        entry.storyboard?.base ??
        entry.creative?.base ??
        (parent !== undefined ? Option.getOrUndefined(latestVersion(book, parent))?.id : undefined);

      const versions = works.map((value, index) =>
        asVersion(entry, index, value, `${feedbackId}/${index}/result`, base),
      );

      const commit = (next: Option.Option<Planning>) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* publishArtwork(yield* stageArtwork(item, board?.artwork ?? NO_ARTWORK));

            if (Option.isSome(next)) yield* writePlanning(item, syncRowBindings(book, next.value));
          }),
        );

      if (existing.length > 0) {
        if (
          existing.length !== versions.length ||
          !versions.every((v, i) => sameValue(v.value, existing[i]!.value))
        )
          return yield* conflict();

        if (save) yield* commit(book === saved ? Option.none() : Option.some(book));

        return applied;
      }

      if (entry.status !== "open")
        return yield* invalid("This request is already resolved. Ask for more in a new request.");

      if (!save) return applied;

      const boards = versions.length > 0 && versions.every((v) => v.value.kind === "board");
      const multi = versions.length > 1 && boards;
      const pending = book.drafts.some((d) => d.base === base && d.value.kind !== "ideas");

      const advance =
        book.current === undefined ||
        ((book.current === base || workingRow(book) === base) && !pending);

      const advanced =
        boards && base !== undefined && !pending && !multi && book.canvas !== undefined
          ? advanceRows(book.canvas, base, versions[0]!.id)
          : book.canvas;

      const baseVersion = base === undefined ? undefined : book.versions.find((v) => v.id === base);

      const newBoards =
        multi || (boards && (base === undefined || baseVersion?.value.kind !== "board"));

      const placed = advanced ?? canvasOf(book);
      const stamp = (book.revision ?? 0) + 1;

      const shotCount = (version: string) => {
        const found =
          versions.find((candidate) => candidate.id === version) ??
          book.versions.find((candidate) => candidate.id === version);

        return found?.value.kind === "board" ? found.value.plan.shots.length : 0;
      };

      const alternatives =
        entry.storyboard === undefined || !multi || base === undefined
          ? undefined
          : placeAlternatives(placed, base, derivedRows(placed, versions), shotCount, stamp);

      const canvas =
        alternatives ??
        (newBoards && (book.canvas !== undefined || multi)
          ? placeRows(placed, derivedRows(placed, versions), stamp)
          : advanced);

      yield* commit(
        Option.some({
          ...book,
          versions: [...book.versions, ...versions],
          ...(advance && { current: versions[0]!.id }),
          ...(canvas !== undefined && { canvas }),
        }),
      );

      return applied;
    },
    (effect, id) => withItemLock("planning", { id }, effect),
  );

/** Whether a planning request ends with a plan: one given, one in the reply, or one saved before. */
export const planningResultFound = Effect.fn("planning.resultFound")(function* (
  item: Item,
  feedbackId: string,
  text: string,
  provided?: PlanningResult,
) {
  if (provided !== undefined || Option.isSome(planningResult(text))) return true;

  return Option.isSome(latestVersion(yield* readPlanning(item), feedbackId));
});

const finishPlanningResult = (save: boolean) =>
  Effect.fn(save ? "planning.finish" : "planning.validate")(function* (
    id: string,
    feedbackId: string,
    text: string,
    provided?: PlanningResult,
    checked?: CheckedArtwork,
    change?: CanvasChange,
  ) {
    const item = yield* getItem(id);
    const entry = yield* findFeedback(item, feedbackId);

    if (!isPlanning(entry) && entry.creative?.kind !== "auto") {
      if (provided !== undefined) return yield* invalid("This request is not a planning request.");

      return { found: false, artwork: NO_ARTWORK, canvas: undefined };
    }

    const result = provided !== undefined ? Option.some(provided) : planningResult(text);

    if (Option.isSome(result)) {
      const artwork = checked ?? (yield* probeArtwork(item, entry, result.value));
      const canvas = yield* recordPlanning(save)(id, feedbackId, result.value, artwork, change);

      return { found: true, artwork, canvas };
    }

    const found = yield* planningResultFound(item, feedbackId, text);

    const canvas =
      found && save && change !== undefined
        ? yield* applyAgentCanvas(id, feedbackId, change.request, change.edit)
        : undefined;

    return { found, artwork: NO_ARTWORK, canvas };
  });

const validateResult = finishPlanningResult(false);

const finishResult = finishPlanningResult(true);

/**
 * finishPlanning for resolve_feedback: an agent's canvas edit for the request is saved in the same
 * planning write as the result, or not at all. Nothing is saved when no plan is found.
 */
export const resolvePlanning = (
  id: string,
  feedbackId: string,
  text: string,
  provided: PlanningResult | undefined,
  checked: CheckedArtwork | undefined,
  change: CanvasChange | undefined,
) => finishResult(id, feedbackId, text, provided, checked, change);

/** Check a planning result without saving it; returns the artwork it probed, for finishPlanning. */
export const validatePlanning = (
  id: string,
  feedbackId: string,
  text: string,
  provided?: PlanningResult,
) => Effect.map(validateResult(id, feedbackId, text, provided), (checked) => checked.artwork);

/**
 * Save a planning result; true if the request ends with a plan. New artwork is probed before the
 * planning lock, or taken from validatePlanning, and pinned only if its files are unchanged since.
 */
export const finishPlanning = (
  id: string,
  feedbackId: string,
  text: string,
  provided?: PlanningResult,
  checked?: CheckedArtwork,
) => Effect.map(finishResult(id, feedbackId, text, provided, checked), (done) => done.found);
