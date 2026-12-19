import { Effect, Option } from "effect";

import { checkAdoption } from "./adoption.ts";
import type { CanvasApplied, CanvasEdit } from "./canvasChange.ts";
import { applyAgentCanvas, prepareCanvasRequest } from "./canvasEdit.ts";
import { anchorSelection } from "./clipSelection.ts";
import type { LiveComposition } from "./composition.ts";
import { chooseRevision } from "./compositionEdits.ts";
import { rememberRevision } from "./compositionRevision.ts";
import { liveComposition, restoreComposition } from "./compositionStore.ts";
import { newUuid } from "./crypto.ts";
import { restoreCode, restoreCodeFrom } from "./editCode.ts";
import { buildContext } from "./editContext.ts";
import { editDir, itemRel, keptFile, variantCodeDir } from "./editFiles.ts";
import { prepareMaterial } from "./editMaterial.ts";
import { editImages, followUpPrompt } from "./editPrompt.ts";
import { saveBefore, snapshotAfter } from "./editSnapshots.ts";
import { hasVersions, markKept, pendingVariants } from "./editVariants.ts";
import { Conflict, type CutfacError, InvalidRequest } from "./errors.ts";
import { recordMedia } from "./historyMedia.ts";
import { withItemLock } from "./itemLock.ts";
import {
  type Item,
  addFeedback,
  answerQuestions,
  feedbackMessage,
  findFeedback,
  getItem,
  mutateItem,
  resolveFeedback,
  updateFeedback,
  withDecision,
} from "./items.ts";
import { isPlanning, type PlanningResult } from "./planningResult.ts";
import {
  preparePlanning,
  freezeProduction,
  finishPlanning,
  planningResultFound,
  validatePlanning,
} from "./planningStore.ts";
import { feedbackForKey } from "./requestKey.ts";
import type { Steer } from "./runRegistry.ts";
import type { AgentPick, EditContext, Feedback, FeedbackInput, FollowUp } from "./schema.ts";
import { planningRequest } from "./storyboard.ts";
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

const editMedia = Effect.fnUntraced(function* (item: Item, input: FeedbackInput) {
  if (isPlanning(input) || input.canvas !== undefined) return undefined;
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

export const steerEdit = Effect.fn("edits.steerEdit")(function* (
  id: string,
  feedbackId: string,
  input: FeedbackInput,
  steer: Steer,
) {
  const current = yield* getItem(id);
  const original = yield* findFeedback(current, feedbackId);
  const media = yield* editMedia(current, input);
  const message = yield* feedbackMessage(id, input, yield* newUuid);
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

  const item = yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => ({
      ...entry,
      followUps: [...(entry.followUps ?? []), followUp],
      variants:
        input.variants !== undefined && input.variants > 1
          ? { saved: [], ...entry.variants, wanted: input.variants }
          : entry.variants,
    })),
  );

  return Option.some<EditRequested>({
    item,
    feedback: yield* findFeedback(item, feedbackId),
    warnings: made?.warnings ?? [],
  });
});

/**
 * Record an edit request: fix its film revision and selection, and mark `preparing` when the
 * range or frame must be made later. A request without media is about the item as a whole, such
 * as making its first video. A request `waiting` for the board's agent gets its "before" side
 * when its turn comes, so it starts from what the requests before it left.
 */
export const acceptEdit = Effect.fn("edits.acceptEdit")(function* (
  id: string,
  input: FeedbackInput,
  waiting?: AgentPick,
) {
  const current = yield* getItem(id);
  const existing = feedbackForKey(current, input.requestKey);

  if (Option.isSome(existing))
    return {
      item: current,
      feedback: existing.value,
      warnings: [],
      live: undefined,
      duplicate: true,
    } satisfies EditAccepted;

  const media = yield* editMedia(current, input);

  const prepared =
    input.storyboard?.base !== undefined ||
    input.creative?.base !== undefined ||
    (input.creative?.kind === "produce" && input.creative.row !== undefined)
      ? yield* preparePlanning(id, input)
      : input;

  const adopted = prepared.creative;

  if (adopted?.adopt !== undefined) yield* checkAdoption(current, adopted);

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

  const canvas =
    input.canvas === undefined ? undefined : yield* prepareCanvasRequest(id, input.canvas);

  const fresh = yield* addFeedback(id, { ...prepared, media: media?.name }, waiting, fixed, canvas);

  if ("duplicate" in fresh && fresh.duplicate === true)
    return {
      item: fresh.item,
      feedback: fresh.feedback,
      warnings: [],
      live: undefined,
      duplicate: true,
    } satisfies EditAccepted;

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

/** Record an edit request and wait for its material files. */
export const requestEdit = Effect.fn("edits.requestEdit")(function* (
  id: string,
  input: FeedbackInput,
  waiting?: AgentPick,
) {
  const accepted = yield* acceptEdit(id, input, waiting);
  const material = yield* prepareMaterial(id, accepted.feedback.id, accepted.live);
  const item = yield* getItem(id);

  return {
    item,
    feedback: yield* findFeedback(item, accepted.feedback.id),
    warnings: [...accepted.warnings, ...material],
  } satisfies EditRequested;
});

export interface ResolvedEdit {
  readonly item: Item;
  readonly canvas?: CanvasApplied;
}

/** Resolve a request, apply any canvas change first, and return the saved item with its summary. */
export const resolveEditWithCanvas = Effect.fn("edits.resolveEditWithCanvas")(function* (
  id: string,
  feedbackId: string,
  resolution: string,
  suggestion?: string,
  planning?: PlanningResult,
  canvas?: CanvasEdit,
  before?: Effect.Effect<void, CutfacError, Workspace>,
) {
  if (before !== undefined) yield* before;
  const item = yield* getItem(id);
  const entry = yield* findFeedback(item, feedbackId);

  if (canvas !== undefined && entry.canvas === undefined)
    return yield* new InvalidRequest({
      message: "This request is not about the canvas; leave out canvas.",
    });

  const canvasOnly =
    entry.canvas !== undefined &&
    (entry.storyboard !== undefined ||
      (!planningRequest(entry.body) &&
        (entry.creative === undefined || entry.creative.conversation === true)));

  if (
    isPlanning(entry) &&
    !canvasOnly &&
    !(yield* planningResultFound(item, feedbackId, resolution, planning))
  )
    return yield* new InvalidRequest({
      message:
        "Include the planning result in resolve_feedback.planning. Use ideas, outline, concepts, changes, or frames as requested.",
    });

  const resolvesPlanning =
    isPlanning(entry) || entry.creative?.kind === "auto" || planning !== undefined;

  if (resolvesPlanning) yield* validatePlanning(id, feedbackId, resolution, planning);

  return yield* withItemLock(
    "composition",
    { id },
    Effect.gen(function* () {
      if (before !== undefined) yield* before;

      const applied =
        canvas === undefined || entry.canvas === undefined
          ? undefined
          : yield* applyAgentCanvas(id, feedbackId, entry.canvas, canvas);

      if (resolvesPlanning) {
        if (yield* finishPlanning(id, feedbackId, resolution, planning)) {
          const resolved = yield* resolveFeedback(id, feedbackId, resolution, suggestion);

          return { item: resolved, ...(applied !== undefined && { canvas: applied }) };
        }
      }

      yield* snapshotAfter(id, feedbackId, true);

      const resolved = yield* resolveFeedback(id, feedbackId, resolution, suggestion);

      return { item: resolved, ...(applied !== undefined && { canvas: applied }) };
    }),
  );
});

/** Resolve a request and keep the result for comparison. Used by agents (MCP) and the runner. */
export const resolveEdit = Effect.fn("edits.resolveEdit")(function* (
  id: string,
  feedbackId: string,
  resolution: string,
  suggestion?: string,
  planning?: PlanningResult,
  canvas?: CanvasEdit,
) {
  const resolved = yield* resolveEditWithCanvas(
    id,
    feedbackId,
    resolution,
    suggestion,
    planning,
    canvas,
  );

  return resolved.item;
});

/** The user keeps the result. */
export const approveEdit = Effect.fn("edits.approveEdit")(function* (
  id: string,
  feedbackId: string,
) {
  const item = yield* snapshotAfter(id, feedbackId);

  if (pendingVariants(yield* findFeedback(item, feedbackId))) {
    return yield* new InvalidRequest({ message: "Pick one of the versions, or keep none" });
  }

  const now = yield* nowIso;

  return yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => withDecision(entry, "approved", now)),
  );
});

/**
 * The user rolls the media, and the agent's code with it, back to how they were when the request was
 * made. A request's versions stay to switch to, until the item is done.
 */
export const restoreBefore = Effect.fn("edits.restoreBefore")(function* (
  id: string,
  feedbackId: string,
) {
  const ws = yield* Workspace;
  const item = yield* snapshotAfter(id, feedbackId);
  const f = yield* findFeedback(item, feedbackId);
  const before = f.context?.before;

  // Versions not picked from, or a pick undone, already left the media as it was.
  const asItWas = hasVersions(f) && f.decision !== "approved";

  if (f.context?.beforeRevision !== undefined) {
    if (!asItWas)
      yield* chooseRevision(
        item,
        f.context.beforeRevision,
        { cause: "restore", feedbackId },
        f.context.afterRevision ?? f.context.beforeRevision,
      );
  } else if (!asItWas) {
    if (f.media === undefined || before === undefined) {
      return yield* new InvalidRequest({ message: "This request has no saved before version" });
    }

    yield* ws.copy(`${item.dir}/${before}`, `${item.dir}/${f.media}`);
    yield* restoreComposition(item, f.media);
    yield* recordMedia(item, [{ media: f.media, file: before }], { cause: "restore", feedbackId });
  }

  if (f.context?.beforeRevision === undefined) yield* restoreCode(item, feedbackId);
  const now = yield* nowIso;

  return yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => {
      if (entry.variants === undefined) return withDecision(entry, "restored", now);
      const { combined: _, part: _part, ...variants } = entry.variants;

      return withDecision({ ...entry, variants }, "restored", now);
    }),
  );
});

/**
 * The user keeps one of the versions: it becomes the request's result. The others stay, so the
 * user can switch to one, until the item is done.
 */
export const pickVariant = Effect.fn("edits.pickVariant")(function* (
  id: string,
  feedbackId: string,
  variantId: string,
) {
  const ws = yield* Workspace;
  const item = yield* snapshotAfter(id, feedbackId);
  const f = yield* findFeedback(item, feedbackId);

  if (!hasVersions(f)) {
    return yield* new InvalidRequest({ message: `No versions to pick from on ${feedbackId}` });
  }

  const chosen = f.variants.saved.find((v) => v.id === variantId);

  if (chosen === undefined) {
    return yield* new InvalidRequest({ message: `No version ${variantId} on ${feedbackId}` });
  }

  if (
    f.decision === "approved" &&
    f.variants.picked === chosen.label &&
    f.variants.combined === undefined
  )
    return item;

  const { media } = f.variants;

  if (chosen.revision !== undefined) {
    let master: string | undefined;

    if (chosen.file.endsWith(".mp4")) {
      const dest = keptFile(item, f.id, chosen.id, media);
      yield* ws.copy(`${item.dir}/${chosen.file}`, dest);
      master = itemRel(item, dest);
    }

    const { after, revision } = yield* chooseRevision(item, chosen.revision, {
      cause: "edit",
      feedbackId,
      variant: chosen.label,
      master,
    });

    return yield* markKept(item, feedbackId, chosen.label, after, revision);
  }

  const kept = keptFile(item, f.id, chosen.id, media);
  yield* ws.copy(`${item.dir}/${chosen.file}`, kept);
  yield* ws.copy(kept, `${item.dir}/${media}`);
  const file = itemRel(item, kept);
  yield* restoreCodeFrom(item, variantCodeDir(item, f.id, chosen.id));
  yield* restoreComposition(item, media);
  yield* recordMedia(item, [{ media, file, base: f.context?.before }], {
    cause: "edit",
    feedbackId,
    variant: chosen.label,
  });

  return yield* markKept(item, feedbackId, chosen.label, file);
});
