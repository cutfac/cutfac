import { Effect, Option } from "effect";

import { checkAdoption } from "./adoption.ts";
import { prepareCanvasRequest } from "./canvasEdit.ts";
import { anchorSelection } from "./clipSelection.ts";
import type { LiveComposition } from "./composition.ts";
import { rememberRevision } from "./compositionRevision.ts";
import { liveComposition } from "./compositionStore.ts";
import { newUuid } from "./crypto.ts";
import { buildContext } from "./editContext.ts";
import { editDir } from "./editFiles.ts";
import { editImages, followUpPrompt } from "./editPrompt.ts";
import { saveBefore } from "./editSnapshots.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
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
import { freezeProduction, preparePlanning } from "./planningStore.ts";
import { feedbackForKey } from "./requestKey.ts";
import type { Steer } from "./runRegistry.ts";
import type { AgentPick, EditContext, Feedback, FeedbackInput, FollowUp } from "./schema.ts";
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
