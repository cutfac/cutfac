import { Effect, Option, Schema } from "effect";

import { adoptedPlan, checkAdoption } from "./adoption.ts";
import type { CanvasRequest } from "./canvasChange.ts";
import { canvasRequestOf } from "./canvasEdit.ts";
import { syncRowBindings } from "./canvasFigureEdit.ts";
import { CreativeRequest, Outline, Pitch } from "./creative.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import { type IfMatch, checkMatch, checkOwner, ownerOf } from "./itemRevision.ts";
import { getItem, type Item } from "./items.ts";
import { creativeFor, type Planning, type PlanVersion } from "./planning.ts";
import { advanceRows, canvasOf, rowOf } from "./planningCanvas.ts";
import { loadPlanning, withPlanningWrite, writePlanning } from "./planningFile.ts";
import { PlanValue } from "./planningResult.ts";
import { storedRequestForKey } from "./requestKey.ts";
import { type Feedback, type FeedbackInput, ItemPointer } from "./schema.ts";
import { Concept } from "./storyboard.ts";
import { checkArtwork } from "./styleFrameStore.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

const invalid = (message: string) => new InvalidRequest({ message });

const conflict = () =>
  new Conflict({
    message: "The plan changed elsewhere. Open the latest version or save your edits separately.",
  });

export const versionOf = Effect.fnUntraced(function* (book: Planning, id: string) {
  const version = book.versions.find((v) => v.id === id);

  if (version === undefined) return yield* conflict();

  return version;
});

export const checkpoint = Effect.fn("planning.checkpoint")(function* (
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
    book: syncRowBindings(book, {
      ...book,
      current: next.id,
      versions: [...book.versions, next],
      drafts: book.drafts.filter((d) => d.base !== version.id),
      ...(book.canvas !== undefined && {
        canvas: advanceRows(book.canvas, version.id, next.id),
      }),
    }),
    version: next,
  };
});

const samePlan = Schema.toEquivalence(Concept);

const sameOutline = Schema.toEquivalence(Outline);

const sameIdeas = Schema.toEquivalence(Schema.Array(Pitch));

/** The request as it will be saved, and the plan once a draft it was made from is a version. */
const checkpointRequest = Effect.fnUntraced(function* (
  item: Item,
  original: Planning,
  input: FeedbackInput,
) {
  const target = input.storyboard ?? input.creative;
  const base = target?.base;
  const row = input.creative?.kind === "produce" ? input.creative.row : undefined;
  const unchanged = { input, book: original };

  if (target === undefined || base === undefined) {
    if (row !== undefined && Option.isNone(rowOf(canvasOf(original), original.versions, { row })))
      return yield* invalid("That storyboard row was removed. Pick a row to make the video from.");

    return unchanged;
  }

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

  if (submitted !== undefined && (current.plan === undefined || !samePlan(submitted, current.plan)))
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

  if (request?.kind === "produce" && current.plan !== undefined) {
    const whole = current.plan;

    const plan =
      request.adopt === undefined ? whole : Option.getOrElse(adoptedPlan(request), () => whole);

    yield* checkArtwork(item, plan);
  }

  if (input.storyboard !== undefined) {
    const plan = current.plan!;
    const shotIds = input.storyboard.selected.map((n) => plan.shots[n - 1]!.id!);

    return {
      input: { ...input, storyboard: { ...input.storyboard, plan, base: version.id, shotIds } },
      book,
    };
  }

  if (request === undefined) return yield* invalid("Choose a planning request.");
  const fresh = request.kind === "ideas" && request.conversation !== true ? {} : current;

  return {
    input: { ...input, creative: { ...request, ...fresh, kind: request.kind, base: version.id } },
    book,
  };
});

/**
 * Under the planning lock, from one read of the plan: check it is still the one `ifMatch` names,
 * checkpoint the draft a request on a version was made from, and fix the request's canvas
 * selection. A request sent before is found by its key first, so a retry never checkpoints a draft
 * made after its first send. `authorize` runs once the request is found valid, before the
 * checkpoint is saved.
 */
export type PlanningRequest =
  | {
      readonly duplicate: true;
      readonly item: Item;
      readonly feedback: Feedback;
      readonly steered: boolean;
    }
  | {
      readonly duplicate: false;
      readonly input: FeedbackInput;
      readonly canvas: CanvasRequest | undefined;
      readonly checkpointed?: true;
    };

const ready = (input: FeedbackInput, canvas: CanvasRequest | undefined): PlanningRequest => ({
  duplicate: false,
  input,
  canvas,
});

export const preparePlanning = <E = never, R = never>(
  id: string,
  input: FeedbackInput,
  ifMatch?: IfMatch,
  authorize: Effect.Effect<void, E, R> = Effect.void,
) =>
  withPlanningWrite(
    id,
    Effect.gen(function* () {
      const item = yield* getItem(id);
      const existing = storedRequestForKey(item, input.requestKey);

      if (Option.isSome(existing))
        return { duplicate: true, item, ...existing.value } satisfies PlanningRequest;
      const owner = ownerOf(item);
      yield* checkOwner(ifMatch, owner);
      const target = input.storyboard ?? input.creative;

      const reads =
        target?.base !== undefined ||
        (input.creative?.kind === "produce" && input.creative.row !== undefined) ||
        input.canvas !== undefined ||
        ifMatch?.planning !== undefined;

      if (!reads) return ready(input, undefined);
      const read = yield* loadPlanning(item);
      yield* checkMatch(ifMatch, "planning", owner, read.revision);
      const checked = yield* checkpointRequest(item, read.book, input);

      const selection =
        input.canvas === undefined ? undefined : yield* canvasRequestOf(checked.book, input.canvas);

      if (checked.book === read.book) return ready(checked.input, selection);

      if (checked.input.creative?.adopt !== undefined)
        yield* checkAdoption(item, checked.input.creative);
      yield* authorize;
      yield* checkOwner({ owner }, ownerOf(yield* getItem(id)));
      const saved = yield* writePlanning(item, checked.book);

      return {
        duplicate: false,
        input: checked.input,
        canvas:
          selection === undefined ? undefined : { ...selection, revision: saved.revision ?? 0 },
        checkpointed: true,
      } satisfies PlanningRequest;
    }),
    "item",
  );

export const ProductionCopy = Schema.Struct({
  version: Schema.Literal(1),
  feedbackId: Schema.String,
  at: Schema.String,
  body: Schema.String,
  attachments: Schema.optional(Schema.Array(Schema.String)),
  pointers: Schema.optional(Schema.Array(ItemPointer)),
  creative: CreativeRequest,
});

const encodeProduction = Schema.encodeEffect(Schema.fromJsonString(ProductionCopy));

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
      pointers: entry.pointers,
      creative,
    }).pipe(Effect.orDie),
  );
});
