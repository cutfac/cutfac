import { Effect, Option, Result, Schema } from "effect";

import { CreativeRequest, Outline, Pitch } from "./creative.ts";
import { newUuid } from "./crypto.ts";
import { Conflict, InvalidRequest, WorkspaceError } from "./errors.ts";
import { fileKey, slugify } from "./fileName.ts";
import { withItemLock } from "./itemLock.ts";
import { findFeedback, getItem, type Item } from "./items.ts";
import {
  asVersion,
  creativeFor,
  latestVersion,
  Planning,
  priorPlanning,
  type PlanVersion,
  type PlanningChange,
} from "./planning.ts";
import { advanceRows, applyCanvasOps, canvasOf, placeRows, rowOf } from "./planningCanvas.ts";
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

const planFile = (item: Item) => `${item.dir}/planning.json`;

const json = Schema.fromJsonString(Planning);

const decode = Schema.decodeEffect(json);

const encode = Schema.encodeEffect(json);

const invalid = (message: string) => new InvalidRequest({ message });

const conflict = () =>
  new Conflict({
    message: "The plan changed elsewhere. Open the latest version or save your edits separately.",
  });

const unreadable = () =>
  new WorkspaceError({ message: "Cannot read planning.json. Your plan has not been overwritten." });

export const readPlanning = Effect.fn("planning.read")(function* (item: Item) {
  const ws = yield* Workspace;
  const file = planFile(item);

  if (!(yield* ws.exists(file))) return priorPlanning(item.doc.created ?? "", item.doc.feedback);
  const book = yield* decode(yield* ws.readText(file)).pipe(Effect.mapError(unreadable));

  if (book.created !== (item.doc.created ?? "")) return yield* conflict();
  const ids = new Set(book.versions.map((v) => v.id));

  if (
    ids.size !== book.versions.length ||
    (book.current !== undefined && !ids.has(book.current)) ||
    new Set(book.drafts.map((d) => d.base)).size !== book.drafts.length ||
    book.drafts.some((d) => book.versions.find((v) => v.id === d.base)?.value.kind !== d.value.kind)
  )
    return yield* unreadable();

  return book;
});

export const planningDetail = Effect.fn("planning.detail")(function* (item: Item) {
  return yield* readPlanning(item).pipe(
    Effect.match({
      onSuccess: (planning) => ({ planning: { ...planning, canvas: canvasOf(planning) } }),
      onFailure: (error) => ({ planningError: error.message }),
    }),
  );
});

const write = Effect.fn("planning.write")(function* (item: Item, book: Planning) {
  const ws = yield* Workspace;

  const saved = { ...book, revision: (book.revision ?? 0) + 1 };

  const content = yield* encode(saved).pipe(
    Effect.mapError(() => invalid("This plan could not be saved.")),
  );

  yield* ws.writeText(planFile(item), content);

  return saved;
});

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
      const next = applyCanvasOps(canvas, change.ops, book.versions);

      if (Result.isFailure(next))
        return yield* next.failure.conflict
          ? new Conflict({ message: next.failure.message })
          : invalid(next.failure.message);

      if (next.success === canvas) return book;

      return yield* write(item, { ...book, canvas: next.success });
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
        parent: version.id,
        at: yield* nowIso,
        value,
      };

      if (change.kind === "fork" && forkRow !== undefined) {
        const placed = applyCanvasOps(
          canvasOf(book),
          [{ op: "add", item: { kind: "row", ...forkRow, version: copy.id } }],
          [...book.versions, copy],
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

const recordPlanning = Effect.fn("planning.record")(
  function* (id: string, feedbackId: string, result: PlanningResult) {
    const item = yield* getItem(id);
    const entry = yield* findFeedback(item, feedbackId);

    const works: readonly PlanValue[] =
      "frames" in result && entry.storyboard?.styleFrames === true
        ? [
            {
              kind: "board",
              plan: yield* colorBoard(item, feedbackId, entry.storyboard, result.frames),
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

    const canvas =
      newBoards && (book.canvas !== undefined || multi)
        ? placeRows(
            advanced ?? canvasOf(book),
            versions.map((v) => ({ id: "row-" + slugify(v.id), version: v.id })),
          )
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

export const finishPlanning = Effect.fn("planning.finish")(function* (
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
    yield* recordPlanning(id, feedbackId, result.value);

    return true;
  }

  const existing = yield* readPlanning(item);

  if (Option.isSome(latestVersion(existing, feedbackId))) return true;

  return false;
});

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
