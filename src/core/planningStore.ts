import { Effect, Option, Result, Schema } from "effect";

import { undoCanvasEdit } from "./canvasUndo.ts";
import { CreativeRequest, Outline, Pitch } from "./creative.ts";
import { newUuid } from "./crypto.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import { withItemLock } from "./itemLock.ts";
import { findFeedback, getItem, type Item } from "./items.ts";
import {
  asVersion,
  creativeFor,
  latestVersion,
  Planning,
  type PlanVersion,
  type PlanningChange,
} from "./planning.ts";
import {
  advanceRows,
  applyCanvasOps,
  canvasOf,
  derivedRows,
  placeRows,
  rowOf,
} from "./planningCanvas.ts";
import { planningDetail, readPlanning, writePlanning } from "./planningFile.ts";
import {
  identifyShots,
  isPlanning,
  planningResult,
  plansFrom,
  PlanValue,
  type PlanningResult,
} from "./planningResult.ts";
import type { Feedback, FeedbackInput } from "./schema.ts";
import { Concept } from "./storyboard.ts";
import { checkArtwork, colorBoard } from "./styleFrameStore.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

export { planningDetail, readPlanning, writePlanning };

const invalid = (message: string) => new InvalidRequest({ message });

const conflict = () =>
  new Conflict({
    message: "The plan changed elsewhere. Open the latest version or save your edits separately.",
  });

const write = writePlanning;

const versionOf = Effect.fnUntraced(function* (book: Planning, id: string) {
  const version = book.versions.find((v) => v.id === id);

  if (version === undefined) return yield* conflict();

  return version;
});

const checkpoint = Effect.fn("planning.checkpoint")(function* (
  book: Planning,
  version: PlanVersion,
) {
  const draft = book.drafts.find((d) => d.base === version.id);

  if (draft === undefined || draft.value.kind === "ideas") return { book, version };

  if (!Schema.is(PlanValue)(draft.value))
    return yield* invalid("Complete the draft before saving a version.");

  const next: PlanVersion = {
    ...version,
    id: draft.token,
    parent: version.id,
    manual: true,
    origin: "edit",
    at: yield* nowIso,
    value: draft.value,
  };

  return {
    book: {
      ...book,
      current: next.id,
      versions: [...book.versions, next],
      drafts: book.drafts.filter((d) => d.base !== version.id),
      ...(book.canvas !== undefined && {
        canvas: advanceRows(book.canvas, version.id, next.id),
      }),
    },
    version: next,
  };
});

export const changePlanning = Effect.fn("planning.change")(
  function* (id: string, change: PlanningChange) {
    const item = yield* getItem(id);
    const book = yield* readPlanning(item);

    if (change.kind === "canvas") {
      const canvas = canvasOf(book);
      const next = applyCanvasOps(canvas, change.ops, book.versions, (book.revision ?? 0) + 1);

      if (Result.isFailure(next))
        return yield* next.failure.conflict
          ? new Conflict({ message: next.failure.message })
          : invalid(next.failure.message);

      if (next.success === canvas) return book;

      return yield* write(item, { ...book, canvas: next.success });
    }

    if (change.kind === "canvas-undo") {
      const records = book.canvasChanges ?? [];
      const record = records.findLast((entry) => entry.feedback === change.feedback);

      if (record === undefined) return yield* invalid("Nothing to undo for that request.");

      const canvas = canvasOf(book);
      const undone = undoCanvasEdit(canvas, record, (book.revision ?? 0) + 1, yield* nowIso);

      if (Result.isFailure(undone))
        return yield* undone.failure.conflict
          ? new Conflict({ message: undone.failure.message })
          : invalid(undone.failure.message);

      if (undone.success.canvas === canvas && undone.success.record === record) return book;

      return yield* write(item, {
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
        return yield* write(item, { ...book, current: version.id });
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

        return yield* write(item, {
          ...book,
          versions: [...book.versions, copy],
          canvas: placed.success,
        });
      }

      return yield* write(item, {
        ...book,
        versions: [...book.versions, copy],
        ...(change.kind === "select" && { current: key }),
        ...(change.kind === "select" &&
          book.canvas !== undefined && { canvas: advanceRows(book.canvas, version.id, key) }),
      });
    }

    if ((draft?.token ?? null) !== change.expected) return yield* conflict();
    const drafts = book.drafts.filter((d) => d.base !== change.base);

    if (change.kind === "discard") return yield* write(item, { ...book, drafts });

    if (change.kind === "checkpoint") {
      const saved = yield* checkpoint(book, version);

      return yield* write(item, saved.book);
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

    return yield* write(item, {
      ...book,
      drafts: [...drafts, { base: change.base, token, value: ready }],
    });
  },
  (effect, id) => withItemLock("planning", { id }, effect),
);

const sameValue = Schema.toEquivalence(PlanValue);

const recordPlanning = (save: boolean) =>
  Effect.fn(save ? "planning.record" : "planning.check")(
    function* (id: string, feedbackId: string, result: PlanningResult) {
      const item = yield* getItem(id);
      const entry = yield* findFeedback(item, feedbackId);

      const works: readonly PlanValue[] =
        "frames" in result && entry.storyboard?.styleFrames === true
          ? [
              {
                kind: "board",
                plan: yield* colorBoard(item, feedbackId, entry.storyboard, result.frames, save),
              },
            ]
          : plansFrom(entry, result);

      if (works.length === 0)
        return yield* invalid(
          "The result does not match this planning request. Only change the requested shots.",
        );

      const book = yield* readPlanning(item);
      const existing = book.versions.filter((v) => v.feedbackId === entry.id && v.manual !== true);
      const parent = entry.storyboard?.parent ?? entry.creative?.parent;

      const base =
        entry.storyboard?.base ??
        entry.creative?.base ??
        (parent !== undefined ? Option.getOrUndefined(latestVersion(book, parent))?.id : undefined);

      const versions = works.map((value, index) =>
        asVersion(entry, index, value, `${feedbackId}/${index}/result`, base),
      );

      if (existing.length > 0) {
        if (
          existing.length !== versions.length ||
          !versions.every((v, i) => sameValue(v.value, existing[i]!.value))
        )
          return yield* conflict();

        return book;
      }

      if (!save) return;

      const boards = versions.length > 0 && versions.every((v) => v.value.kind === "board");
      const multi = versions.length > 1 && boards;
      const pending = book.drafts.some((d) => d.base === base && d.value.kind !== "ideas");
      const advance = book.current === undefined || (book.current === base && !pending);

      const advanced =
        base !== undefined && !pending && !multi && book.canvas !== undefined
          ? advanceRows(book.canvas, base, versions[0]!.id)
          : book.canvas;

      const baseVersion = base === undefined ? undefined : book.versions.find((v) => v.id === base);

      const newBoards =
        multi || (boards && (base === undefined || baseVersion?.value.kind !== "board"));

      const placed = advanced ?? canvasOf(book);

      const canvas =
        newBoards && (book.canvas !== undefined || multi)
          ? placeRows(placed, derivedRows(placed, versions), (book.revision ?? 0) + 1)
          : advanced;

      return yield* write(item, {
        ...book,
        versions: [...book.versions, ...versions],
        ...(advance && { current: versions[0]!.id }),
        ...(canvas !== undefined && { canvas }),
      });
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
  ) {
    const item = yield* getItem(id);
    const entry = yield* findFeedback(item, feedbackId);

    if (!isPlanning(entry) && entry.creative?.kind !== "auto") {
      if (provided !== undefined) return yield* invalid("This request is not a planning request.");

      return false;
    }

    const result = provided !== undefined ? Option.some(provided) : planningResult(text);

    if (Option.isSome(result)) {
      yield* recordPlanning(save)(id, feedbackId, result.value);

      return true;
    }

    return yield* planningResultFound(item, feedbackId, text);
  });

export const validatePlanning = finishPlanningResult(false);

export const finishPlanning = finishPlanningResult(true);

const samePlan = Schema.toEquivalence(Concept);

const sameOutline = Schema.toEquivalence(Outline);

const sameIdeas = Schema.toEquivalence(Schema.Array(Pitch));

export const preparePlanning = Effect.fn("planning.prepare")(
  function* (id: string, input: FeedbackInput) {
    const target = input.storyboard ?? input.creative;
    const base = target?.base;
    const row = input.creative?.kind === "produce" ? input.creative.row : undefined;

    if (target === undefined || base === undefined) {
      if (row !== undefined) {
        const item = yield* getItem(id);
        const original = yield* readPlanning(item);

        if (Option.isNone(rowOf(canvasOf(original), original.versions, { row })))
          return yield* invalid(
            "That storyboard row was removed. Pick a row to make the video from.",
          );
      }

      return input;
    }

    const item = yield* getItem(id);
    const original = yield* readPlanning(item);
    const from = yield* versionOf(original, base);

    if (target.parent !== from.feedbackId) return yield* conflict();
    const { book, version } = yield* checkpoint(original, from);
    const selection = original.drafts.find((d) => d.base === base)?.value;
    const selected = selection?.kind === "ideas" ? selection.selected : undefined;

    const current = yield* creativeFor(version, item.doc.feedback, selected).pipe(
      Effect.fromOption,
      Effect.mapError(conflict),
    );

    const submitted = target.plan;

    if (
      submitted !== undefined &&
      (current.plan === undefined || !samePlan(submitted, current.plan))
    )
      return yield* conflict();

    if (
      input.creative?.outline !== undefined &&
      (current.outline === undefined || !sameOutline(input.creative.outline, current.outline))
    )
      return yield* conflict();

    const request = input.creative;

    if (
      request !== undefined &&
      (request.kind !== "ideas" || request.conversation === true) &&
      !sameIdeas(request.ideas ?? [], current.ideas ?? [])
    )
      return yield* conflict();

    if (input.storyboard !== undefined && current.plan === undefined) return yield* conflict();

    if (row !== undefined && Option.isNone(rowOf(canvasOf(book), book.versions, { row })))
      return yield* invalid("That storyboard row was removed. Pick a row to make the video from.");

    if (request?.kind === "produce" && current.plan !== undefined)
      yield* checkArtwork(item, current.plan);

    if (book !== original) yield* write(item, book);

    if (input.storyboard !== undefined) {
      const plan = current.plan!;
      const shotIds = input.storyboard.selected.map((n) => plan.shots[n - 1]!.id!);

      return { ...input, storyboard: { ...input.storyboard, plan, base: version.id, shotIds } };
    }

    if (request === undefined) return yield* invalid("Choose a planning request.");
    const fresh = request.kind === "ideas" && request.conversation !== true ? {} : current;

    return { ...input, creative: { ...request, ...fresh, kind: request.kind, base: version.id } };
  },
  (effect, id) => withItemLock("planning", { id }, effect),
);

const encodeProduction = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      feedbackId: Schema.String,
      at: Schema.String,
      body: Schema.String,
      attachments: Schema.optional(Schema.Array(Schema.String)),
      creative: CreativeRequest,
    }),
  ),
);

export const freezeProduction = Effect.fn("planning.freeze")(function* (
  item: Item,
  entry: Feedback,
) {
  const creative = entry.creative;

  if (creative?.kind !== "produce") return;
  const ws = yield* Workspace;
  const path = `${item.dir}/history/planning/${fileKey(entry.id)}.json`;
  yield* ws.writeText(
    path,
    yield* encodeProduction({
      version: 1,
      feedbackId: entry.id,
      at: entry.at,
      body: entry.body,
      attachments: entry.attachments,
      creative,
    }).pipe(Effect.orDie),
  );
});
