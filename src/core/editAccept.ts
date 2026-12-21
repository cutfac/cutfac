import { Effect, Option, Predicate, Result } from "effect";

import { checkAdoption } from "./adoption.ts";
import { anchorSelection } from "./clipSelection.ts";
import { type LiveComposition, sources } from "./composition.ts";
import { checkSource, rememberRevision } from "./compositionRevision.ts";
import { liveComposition } from "./compositionStore.ts";
import { newUuid } from "./crypto.ts";
import { buildContext } from "./editContext.ts";
import { editDir } from "./editFiles.ts";
import { editImages, followUpPrompt } from "./editPrompt.ts";
import { saveBefore } from "./editSnapshots.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { type CheckedPointers, checkItemPointers, hasItemPointers } from "./itemPointers.ts";
import { type IfMatch, checkOwner, ownerOf } from "./itemRevision.ts";
import {
  type Item,
  addFeedback,
  answerQuestions,
  feedbackMessage,
  findFeedback,
  getItem,
  mutateItem,
  updateFeedback,
} from "./items.ts";
import { isPlanning } from "./planningResult.ts";
import { type PlanningRequest, freezeProduction, preparePlanning } from "./planningStore.ts";
import { feedbackForKey } from "./requestKey.ts";
import type { Steer } from "./runRegistry.ts";
import type { AgentPick, EditContext, Feedback, FeedbackInput, FollowUp } from "./schema.ts";
import { storedShot } from "./shotContext.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

export interface EditRequested {
  readonly item: Item;
  readonly feedback: Feedback;
  /** Context files that could not be made; the request stands without them. */
  readonly warnings: ReadonlyArray<string>;
}

export interface EditAccepted {
  readonly item: Item;
  readonly feedback: Feedback;
  readonly warnings: ReadonlyArray<string>;
  /** The film the request was made on, so material does not open it again. */
  readonly live: LiveComposition | undefined;
  /** The board already sent this request: its stored entry, made and prepared before. */
  readonly duplicate?: true;
}

const planningOrCanvas = (input: FeedbackInput) =>
  input.canvas !== undefined || isPlanning({ ...input, body: input.body.trim() });

/** A request is checked against the item's incarnation only; its film has its own revision. */
const ownerOnly = (ifMatch: IfMatch | undefined): IfMatch | undefined =>
  ifMatch === undefined ? undefined : { owner: ifMatch.owner };

export const skipsMedia = (input: FeedbackInput) => {
  // Trimming alone must not turn a message with a media selection into a command that ignores it.
  if (
    input.media !== undefined ||
    input.timecode !== undefined ||
    input.region !== undefined ||
    input.revision !== undefined
  )
    return input.canvas !== undefined || isPlanning(input);

  return planningOrCanvas(input);
};

const editMedia = Effect.fnUntraced(function* (item: Item, input: FeedbackInput) {
  if (skipsMedia(input)) return undefined;
  const current = yield* liveComposition(item);

  if (
    Option.isSome(current) &&
    (input.media === undefined || input.media === current.value.film.output)
  ) {
    const live = current.value;

    if (input.revision !== undefined && input.revision !== live.revision)
      return yield* new Conflict({
        message: "The selected film has changed. Review it before sending.",
      });

    return { name: live.film.output, kind: "video" as const, live };
  }

  if (input.revision !== undefined)
    return yield* new Conflict({ message: "The selected film is no longer available." });
  const media = item.media.find((m) => m.name === input.media);

  if (media !== undefined) return { ...media, live: undefined };

  if (input.media !== undefined)
    return yield* new InvalidRequest({ message: `No media named ${input.media} on ${item.id}` });

  if (input.timecode !== undefined || input.region !== undefined)
    return yield* new InvalidRequest({ message: "A range or box needs the media file it is on" });

  return undefined;
});

export const steerEdit = Effect.fn("edits.steerEdit")(function* <E = never, R = never>(
  id: string,
  feedbackId: string,
  input: FeedbackInput,
  steer: Steer,
  authorize: Effect.Effect<void, E, R> = Effect.void,
  ifMatch?: IfMatch,
) {
  if (hasItemPointers(input)) return Option.none<EditRequested>();
  const current = yield* getItem(id);
  yield* checkOwner(ifMatch, ownerOf(current));
  const original = yield* findFeedback(current, feedbackId);
  const media = yield* editMedia(current, input);
  const message = yield* feedbackMessage(id, input, yield* newUuid);

  yield* authorize;
  const selected = input.timecode !== undefined || input.region !== undefined;

  const made =
    media !== undefined && selected
      ? yield* buildContext(current, message, media.name, media.kind, media.live)
      : undefined;

  const followUp: FollowUp = {
    ...message,
    requestKey: input.requestKey,
    media: selected || media?.name !== original.media ? media?.name : undefined,
    context:
      media?.live !== undefined
        ? { ...made?.context, revision: media.live.revision }
        : made?.context,
  };

  const text = yield* followUpPrompt(current, followUp, input.variants);
  const images = yield* editImages(current, followUp);

  if (!(yield* steer(message.id, text, images))) {
    const ws = yield* Workspace;
    yield* ws.remove(editDir(current, message.id)).pipe(Effect.ignore);

    return Option.none<EditRequested>();
  }

  const item = yield* mutateItem(
    id,
    (doc) =>
      updateFeedback(doc, id, feedbackId, (entry) => ({
        ...entry,
        followUps: [...(entry.followUps ?? []), followUp],
        variants:
          input.variants !== undefined && input.variants > 1
            ? { saved: [], ...entry.variants, wanted: input.variants }
            : entry.variants,
      })),
    undefined,
    ownerOnly(ifMatch),
  );

  return Option.some<EditRequested>({
    item,
    feedback: yield* findFeedback(item, feedbackId),
    warnings: made?.warnings ?? [],
  });
});

/**
 * The checks saving the request makes, made before anything is saved: `addFeedback`'s, and
 * `rememberRevision`'s refusal of a film with a missing source, which no remembered revision has.
 */
const checkSaving = Effect.fnUntraced(function* (
  item: Item,
  input: FeedbackInput,
  pointed: CheckedPointers,
  film: LiveComposition | undefined,
) {
  if (input.shot !== undefined) yield* storedShot(item, input.shot);
  yield* feedbackMessage(item.id, input, "", pointed);

  if (film === undefined) return;

  for (const src of sources(film.film))
    if (film.assets[src] === "missing") yield* checkSource(item, src, "missing");
});

const targetsPlan = (input: FeedbackInput) =>
  input.canvas !== undefined || input.storyboard !== undefined || input.creative !== undefined;

const selectEdit = Effect.fnUntraced(function* <E, R>(
  current: Item,
  input: FeedbackInput,
  authorize: Effect.Effect<void, E, R>,
  ifMatch: IfMatch | undefined,
) {
  const { id } = current;
  const pointed = yield* checkItemPointers(id, input.pointers);
  const media = yield* editMedia(current, input);

  yield* checkSaving(current, input, pointed, media?.live);

  // Preparing a plan saves its draft as a version as it checks the request.
  const planning: PlanningRequest = targetsPlan(input)
    ? yield* preparePlanning(id, input, ifMatch, authorize)
    : { duplicate: false, input, canvas: undefined };

  if (planning.duplicate) return planning;
  const prepared = planning.input;
  const adopted = prepared.creative;

  if (adopted?.adopt !== undefined) yield* checkAdoption(current, adopted);
  yield* authorize;

  return { duplicate: false as const, media, prepared, canvas: planning.canvas, pointed };
});

const duplicate = (item: Item, feedback: Feedback): EditAccepted => ({
  item,
  feedback,
  warnings: [],
  live: undefined,
  duplicate: true,
});

const priorRequest = (item: Item, key: string | undefined) =>
  Option.map(feedbackForKey(item, key), (feedback) => duplicate(item, feedback));

/**
 * Record an edit request: fix its film revision and selection, and mark `preparing` when the
 * range or frame must be made later. A request without media is about the item as a whole, such
 * as making its first video. A request `waiting` for the board's agent gets its "before" side
 * when its turn comes, so it starts from what the requests before it left. `authorize` runs once
 * a new request is found valid, before any of it is saved; a request sent before skips it, and
 * so does `ifMatch`: the item must still be the incarnation it names, and a request on the plan
 * the plan it names, checked as the draft it was made from is saved.
 */
export const acceptEdit = Effect.fn("edits.acceptEdit")(function* <E = never, R = never>(
  target: string | Item,
  input: FeedbackInput,
  waiting?: AgentPick,
  authorize: Effect.Effect<void, E, R> = Effect.void,
  ifMatch?: IfMatch,
) {
  const current = Predicate.isString(target) ? yield* getItem(target) : target;
  const { id } = current;
  const existing = priorRequest(current, input.requestKey);

  if (Option.isSome(existing)) return existing.value;
  yield* checkOwner(ifMatch, ownerOf(current));
  const once = yield* Effect.cached(authorize);
  const selection = yield* Effect.result(selectEdit(current, input, once, ifMatch));

  if (Result.isFailure(selection)) {
    if (input.requestKey !== undefined) {
      const concurrent = priorRequest(yield* getItem(id), input.requestKey);

      if (Option.isSome(concurrent)) return concurrent.value;
    }

    return yield* Effect.fail(selection.failure);
  }

  if (selection.success.duplicate)
    return duplicate(selection.success.item, selection.success.feedback);

  const { media, prepared, canvas, pointed } = selection.success;
  const film = media?.live;
  let fixed: EditContext | undefined;

  if (film !== undefined) {
    yield* rememberRevision(current, film);

    const anchor = anchorSelection(film.film, {
      start: input.timecode,
      end: input.end,
      region: input.region,
    });

    const base: EditContext = { revision: film.revision };

    fixed = Option.isSome(anchor) ? { ...base, anchor: anchor.value } : base;
  }

  const makesFiles =
    media !== undefined &&
    (film !== undefined
      ? input.timecode !== undefined || input.region !== undefined
      : media.kind === "image" || input.timecode !== undefined || input.region !== undefined);

  if (makesFiles) fixed = { ...fixed, preparing: true };

  // Media snapshots take the history lock before the item lease and can fail after acceptance.
  const startAtAcceptance =
    waiting === undefined && prepared.creative?.kind !== "produce" && planningOrCanvas(prepared);

  const fresh = yield* addFeedback(
    id,
    { ...prepared, media: media?.name },
    waiting,
    fixed,
    canvas,
    startAtAcceptance,
    pointed,
    true,
    ownerOnly(ifMatch),
  );

  if (fresh.duplicate === true) return duplicate(fresh.item, fresh.feedback);

  if (startAtAcceptance) return { ...fresh, warnings: [], live: film } satisfies EditAccepted;

  const warnings = yield* freezeProduction(fresh.item, fresh.feedback).pipe(
    Effect.match({
      onSuccess: () => [],
      onFailure: () => [
        "The production request is saved, but its extra copy in history/planning could not be written.",
      ],
    }),
  );

  const answered = yield* answerQuestions(fresh.item, fresh.feedback.id);
  const added = { item: answered, feedback: yield* findFeedback(answered, fresh.feedback.id) };

  if (waiting !== undefined) {
    return {
      item: added.item,
      feedback: added.feedback,
      warnings,
      live: film,
    } satisfies EditAccepted;
  }

  const baseline = yield* nowIso;
  const before = yield* saveBefore(added.item, added.feedback, film);

  const item = yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, added.feedback.id, (entry) => ({
      ...entry,
      baseline,
      context: before === undefined ? entry.context : { ...entry.context, ...before },
    })),
  );

  return {
    item,
    feedback: yield* findFeedback(item, added.feedback.id),
    warnings,
    live: film,
  } satisfies EditAccepted;
});
