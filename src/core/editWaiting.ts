import { Effect, Ref } from "effect";

import { editDir } from "./editFiles.ts";
import { saveBefore } from "./editSnapshots.ts";
import { InvalidRequest, type NotFound } from "./errors.ts";
import { findFeedback, getItem, type Item, mutateItem, updateFeedback } from "./items.ts";
import type { AgentName, AgentPick, Feedback, ItemDoc } from "./schema.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

/** A request lined up for the board's agent. */
export type Waiting = Feedback & { readonly waiting: AgentName };

export const isWaiting = (f: Feedback): f is Waiting =>
  f.waiting !== undefined && f.status === "open";

/** The agent, model, and effort a waiting request was sent to. */
export const waitingPick = (f: Waiting): AgentPick => ({
  agent: f.waiting,
  model: f.model,
  effort: f.effort,
});

/** The requests waiting for the board's agent on an item, in the order they were made. */
export const waitingLine = (doc: ItemDoc): ReadonlyArray<Waiting> => doc.feedback.filter(isWaiting);

const hasBefore = (f: Feedback) =>
  f.baseline !== undefined ||
  f.context?.before !== undefined ||
  f.context?.beforeRevision !== undefined;

/**
 * Ready a request for its run. One that waited for others on the item leaves the line, so it can
 * no longer be reworded or cancelled, and starts from what they left: the media is saved as its
 * "before" side now, and its changes count from now. A request that already has its "before"
 * side keeps it.
 */
export const beginEdit = Effect.fn("edits.beginEdit")(function* (id: string, feedbackId: string) {
  const item = yield* getItem(id);
  const f = yield* findFeedback(item, feedbackId);
  const started = f.waiting !== undefined;
  const saved = hasBefore(f);

  if (!started && saved) return { item, feedback: f };

  const baseline = saved ? undefined : yield* nowIso;
  const before = saved ? undefined : yield* saveBefore(item, f);

  const next = yield* mutateItem(id, (doc) =>
    updateFeedback(doc, id, feedbackId, (entry) => {
      const moved: Feedback = started
        ? { ...entry, waiting: undefined, model: undefined, effort: undefined }
        : entry;

      if (saved) return moved;

      return {
        ...moved,
        baseline,
        context: before === undefined ? moved.context : { ...moved.context, ...before },
      };
    }),
  );

  return { item: next, feedback: yield* findFeedback(next, feedbackId) };
});

/** `item` once the run started for the request saves it: out of the waiting line. */
export const leftLine = (item: Item, feedbackId: string): Item => ({
  ...item,
  doc: {
    ...item.doc,
    feedback: item.doc.feedback.map((entry) =>
      entry.id === feedbackId
        ? { ...entry, waiting: undefined, model: undefined, effort: undefined }
        : entry,
    ),
  },
});

/** Change what a request still waiting for its turn asks for. */
export const rewordWaiting = Effect.fn("edits.rewordWaiting")(function* (
  id: string,
  feedbackId: string,
  body: string,
) {
  const text = body.trim();

  if (text === "") return yield* new InvalidRequest({ message: "A request needs a message" });

  return yield* mutateItem(id, (doc): Effect.Effect<ItemDoc, InvalidRequest | NotFound> =>
    doc.feedback.some((f) => f.id === feedbackId && isWaiting(f))
      ? updateFeedback(doc, id, feedbackId, (entry) => ({ ...entry, body: text }))
      : Effect.fail(new InvalidRequest({ message: "Only a waiting request can be changed" })),
  );
});

/**
 * Take requests out of the item's waiting line: the one named, or all of them. They never ran, so
 * they go, with the files made for them, once the item is saved without them.
 */
export const cancelWaiting = Effect.fn("edits.cancelWaiting")(function* (
  id: string,
  feedbackId?: string,
) {
  const ws = yield* Workspace;

  const cancelled = (f: Feedback) =>
    isWaiting(f) && (feedbackId === undefined || f.id === feedbackId);

  const { doc } = yield* getItem(id);

  if (feedbackId !== undefined && !doc.feedback.some(cancelled)) {
    return yield* new InvalidRequest({ message: "Only a waiting request can be cancelled" });
  }

  const folders = yield* Ref.make<ReadonlyArray<string>>([]);
  const committed = yield* Ref.make(false);

  const takeBack = Effect.gen(function* () {
    if (!(yield* Ref.get(committed))) return;

    for (const folder of yield* Ref.get(folders)) yield* Effect.ignore(ws.remove(folder));
  });

  // One may have started since it was read; it stays. Only folders there while the item is locked
  // are taken: a new request's id never names one, so none of them can be a newer request's.
  return yield* mutateItem(
    id,
    (current, item) =>
      Effect.gen(function* () {
        const feedback = current.feedback.filter((f) => !cancelled(f));
        const kept = new Set(feedback.map((f) => f.id));

        const gone = current.feedback
          .filter((f) => cancelled(f) && !kept.has(f.id))
          .map((f) => editDir(item, f.id));

        yield* Ref.set(folders, yield* Effect.filter(gone, (folder) => ws.exists(folder)));

        return { ...current, feedback };
      }),
    (save) => Effect.andThen(save, Ref.set(committed, true)),
  ).pipe(Effect.ensuring(takeBack));
});
