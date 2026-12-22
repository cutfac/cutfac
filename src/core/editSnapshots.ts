import { Effect, Option } from "effect";

import type { LiveComposition } from "./composition.ts";
import { returnToSelectionInLock, saveSelection, withFilmLockWaiting } from "./compositionEdits.ts";
import { trackDraft } from "./compositionHistory.ts";
import { rememberRevision } from "./compositionRevision.ts";
import { liveComposition } from "./compositionStore.ts";
import { saveCode, saveDraft, restoreDraft } from "./editCode.ts";
import { afterFile, beforeFile, itemRel } from "./editFiles.ts";
import { pendingVariants } from "./editVariants.ts";
import { InvalidRequest } from "./errors.ts";
import { type MediaCapture, putBack, recordMedia } from "./historyMedia.ts";
import { readHistory } from "./historyStore.ts";
import { type Item, findFeedback, getItem, mutateItem, updateFeedback } from "./items.ts";
import { isPlanning } from "./planningResult.ts";
import type { Feedback } from "./schema.ts";
import { isoMillis } from "./time.ts";
import { Workspace } from "./workspace.ts";

/**
 * Save the media as it is now: the request's file as its "before" side, with the agent's code
 * beside it, and the item's files in its history, so what the agent changes can be undone.
 * Returns the item-relative copy, if any. Planning and canvas requests leave the video alone and
 * keep no copy.
 */
export const saveBefore = Effect.fnUntraced(function* (
  item: Item,
  f: Feedback,
  shown?: LiveComposition,
) {
  if (isPlanning(f) || f.canvas !== undefined) return undefined;
  const ws = yield* Workspace;
  const mediaName = f.media;
  const live = shown ?? Option.getOrUndefined(yield* liveComposition(item));

  if (live !== undefined && mediaName === live.film.output) return yield* saveSelection(item, live);

  if (mediaName === undefined) {
    yield* saveDraft(item, f.id);
    const captures = item.media.map((m) => ({ media: m.name, start: true }));
    yield* recordMedia(item, captures, { cause: "outside" });

    return undefined;
  }

  if (!item.media.some((m) => m.name === mediaName)) {
    return yield* new InvalidRequest({ message: `${mediaName} is no longer on ${item.id}` });
  }

  const before = beforeFile(item, f.id, mediaName);
  yield* ws.copy(`${item.dir}/${mediaName}`, before);
  yield* saveCode(item, f.id);
  const file = itemRel(item, before);
  yield* recordMedia(item, [{ media: mediaName, file, start: true }], { cause: "outside" });

  return { before: file };
});

/** When the request's changes start counting, in epoch milliseconds: when work on it began. */
export const baselineMillis = (f: Feedback) => isoMillis(f.baseline ?? f.at);

/** While the user hasn't picked one of a request's saved takes, the film is shown as it was. */
export const showsBaseline = (f: Feedback) =>
  !isPlanning(f) &&
  pendingVariants(f) &&
  (f.context?.beforeRevision !== undefined ||
    (f.media === undefined && f.variants.saved.every((v) => v.revision !== undefined)));

/**
 * Save the media as it is now as the "after" side, if it changed since the request.
 * Agents edit the media file in place, so a later request would otherwise lose this result.
 * Files the request changed are also saved into the item's history, so they can be undone.
 * While versions wait for the user's pick on an open request, the media is put back as it was
 * instead; once the request is closed, it was put back then, and what came after stays.
 * The caller holds the item's film lock; with `still`, the request read under it must pass, or
 * nothing changes.
 */
export const snapshotAfterInLock = Effect.fn("edits.snapshotAfter")(function* (
  id: string,
  feedbackId: string,
  still?: (f: Feedback) => boolean,
) {
  const item = yield* getItem(id);
  const f = yield* findFeedback(item, feedbackId);

  if (still !== undefined && !still(f)) return item;

  if (isPlanning(f) || f.canvas !== undefined || f.decision !== undefined || f.status !== "open")
    return item;

  const baseline = f.context?.beforeRevision;

  if (showsBaseline(f)) {
    yield* returnToSelectionInLock(item, f, baseline);

    return yield* getItem(id);
  }

  if (baseline !== undefined) {
    if (f.context?.afterRevision !== undefined) return item;
    const history = yield* readHistory(item);

    const result = history.versions.findLast(
      (v) => v.feedbackId === f.id && v.media === f.media && v.cause === "edit",
    );

    if (result?.revision !== undefined) {
      if (result.revision === baseline) return item;

      return yield* mutateItem(id, (doc) =>
        updateFeedback(doc, id, feedbackId, (entry) => ({
          ...entry,
          context: { ...entry.context, after: result.file, afterRevision: result.revision },
        })),
      );
    }

    const live = yield* liveComposition(item);

    if (Option.isNone(live) || live.value.revision === baseline) return item;
    const active = history.heads[live.value.film.output]?.version;

    if (
      history.versions.some(
        (v) => v.id === active && v.cause === "edit" && v.revision === live.value.revision,
      )
    )
      return item;
    const after = yield* rememberRevision(item, live.value);
    yield* trackDraft(item, live.value, { cause: "edit", feedbackId });

    return yield* mutateItem(id, (doc) =>
      updateFeedback(doc, id, feedbackId, (entry) => ({
        ...entry,
        context: { ...entry.context, after, afterRevision: live.value.revision },
      })),
    );
  }

  // The media stays as it was until the user picks one of the versions.
  if (pendingVariants(f)) {
    yield* putBack(item, f.variants.media);

    if (f.media === undefined) yield* restoreDraft(item, f.id);

    return yield* getItem(id);
  }

  const after = yield* saveAfter(item, f);

  const captures = item.media.map(({ name }): MediaCapture => {
    if (name !== f.media) return { media: name, start: f.media === undefined };

    return after === undefined
      ? { media: name }
      : { media: name, file: after, base: f.context?.before };
  });

  yield* recordMedia(item, captures, { cause: "edit", feedbackId });

  if (after === undefined) return item;

  return yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => ({
      ...entry,
      context: { ...entry.context, after },
    })),
  );
});

/** snapshotAfterInLock under the item's film lock, waiting while another process holds it. */
export const snapshotAfter = (id: string, feedbackId: string, still?: (f: Feedback) => boolean) =>
  withFilmLockWaiting({ id }, snapshotAfterInLock(id, feedbackId, still));

/** Copy the request's media to its "after" file once it changed. Returns the item-relative copy. */
const saveAfter = Effect.fnUntraced(function* (item: Item, f: Feedback) {
  const ws = yield* Workspace;
  const mediaName = f.media;

  if (mediaName === undefined || f.context?.before === undefined || f.context.after !== undefined) {
    return undefined;
  }

  const source = `${item.dir}/${mediaName}`;

  if (!(yield* ws.exists(source))) return undefined;
  const { mtime } = yield* ws.stat(source);

  if (mtime <= baselineMillis(f)) return undefined;
  const after = afterFile(item, f.id, mediaName);
  yield* ws.copy(source, after);

  return itemRel(item, after);
});
