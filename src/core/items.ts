import { Effect, Option, Ref, Result, Struct } from "effect";

import type { CanvasRequest } from "./canvasChange.ts";
import { prepareCanvasRequest } from "./canvasEdit.ts";
import { newUuid } from "./crypto.ts";
import { suggestedPrompt } from "./editReply.ts";
import { Conflict, InvalidRequest, NotFound, type WorkspaceError } from "./errors.ts";
import { type Admission, admitAttachments } from "./feedbackAdmission.ts";
import { inputFieldsOf, resolveInputs } from "./formatSpec.ts";
import { withItemLease } from "./itemLock.ts";
import { itemOnDisk } from "./itemOnDisk.ts";
import { type CheckedPointers, checkItemPointers, hasItemPointers } from "./itemPointers.ts";
import {
  ITEM_FILE,
  type Item,
  checkItemId,
  getItem,
  itemDir,
  listItemIds,
  listItems,
  requireItemDir,
} from "./itemRead.ts";
import { type IfMatch, checkMatch, ownerOf } from "./itemRevision.ts";
import { keptObservations } from "./keptStore.ts";
import {
  type RequestFiles,
  type StagedPart,
  committing,
  newRequestId,
  stagePointerEvidence,
  storingRequest,
  withEvidence,
} from "./pointerEvidenceFiles.ts";
import { checkAttachments } from "./references.ts";
import { feedbackForKey, feedbackForRequest } from "./requestKey.ts";
import {
  type AgentPick,
  type EditContext,
  type Feedback,
  type FeedbackInput,
  ItemDoc,
  type ItemPatch,
  type ItemStatus,
} from "./schema.ts";
import { storedShot } from "./shotContext.ts";
import { cleanSources } from "./sources.ts";
import { nowIso } from "./time.ts";
import { Workspace, type WorkspaceService, slugify } from "./workspace.ts";

export {
  ITEM_FILE,
  type Item,
  getItem,
  isItemId,
  listItemIds,
  listItems,
  requireItemDir,
  upgradeItemDoc,
} from "./itemRead.ts";

/** A short random id for feedback entries. */
export const shortId = Effect.gen(function* () {
  const uuid = yield* newUuid;

  return uuid.replaceAll("-", "").slice(0, 8);
});

/** An item.yaml with nothing but a title and status. */
export function emptyItemDoc(title: string, status: ItemStatus): ItemDoc {
  return {
    title,
    status,
    sources: [],
    feedback: [],
    sessions: {},
  };
}

export interface NewItemInput {
  readonly title: string;
  readonly id?: string | undefined;
  readonly format?: string | undefined;
  readonly hook?: string | undefined;
  readonly notes?: string | undefined;
  /** Values for the format's inputs, by input id; defaults fill in the rest. */
  readonly inputs?: Readonly<Record<string, string>> | undefined;
}

/** A new item's inputs, checked against its format; an item without a format takes none. */
const itemInputs = Effect.fnUntraced(function* (input: NewItemInput) {
  const given = input.inputs ?? {};

  if (input.format === undefined) {
    if (Object.keys(given).length === 0) return {};

    return yield* new InvalidRequest({ message: "Inputs belong to a format; pick one first" });
  }

  return yield* resolveInputs(input.format, yield* inputFieldsOf(input.format), given);
});

/** A folder that has no item.yaml and holds no items, which an explicit id can bring in as is. */
const isAdoptable = Effect.fnUntraced(function* (ws: WorkspaceService, id: string) {
  const dir = itemDir(ws, id);

  if (!(yield* ws.exists(dir)) || (yield* ws.exists(`${dir}/${ITEM_FILE}`))) return false;

  const ids = yield* listItemIds();

  return !ids.some((other) => other.startsWith(`${id}/`));
});

/**
 * Make a folder and item.yaml for a new piece of content. Ids get a `-2`, `-3`… suffix if taken,
 * except that an explicit id naming a folder without item.yaml makes that folder the item.
 */
export const createItem = Effect.fn("items.createItem")(function* (input: NewItemInput) {
  const ws = yield* Workspace;
  const title = input.title.trim();

  if (title === "") return yield* new InvalidRequest({ message: "An item needs a title" });

  const base =
    input.id ?? (input.format === undefined ? slugify(title) : `${input.format}/${slugify(title)}`);

  yield* checkItemId(base);
  let id = base;

  if (input.id === undefined || !(yield* isAdoptable(ws, id))) {
    for (let n = 2; !(yield* ws.claimFolder(itemDir(ws, id))); n++) id = `${base}-${n}`;
  }

  const inputs = yield* itemInputs(input);
  const now = yield* nowIso;

  const doc: ItemDoc = {
    ...emptyItemDoc(title, "drafting"),
    format: input.format,
    hook: input.hook,
    notes: input.notes,
    inputs: Object.keys(inputs).length === 0 ? undefined : inputs,
    created: now,
    updated: now,
  };

  yield* ws.writeYaml(`${itemDir(ws, id)}/${ITEM_FILE}`, ItemDoc, doc);

  return yield* getItem(id);
});

/**
 * Read-modify-write an item, one at a time per item across processes, so an agent run, an MCP
 * server and the board writing the same item.yaml do not drop each other's changes. `change`
 * returns the next doc, or fails to leave the file as it is; it must not write the item itself.
 * `commit` writes the next doc with the `save` it is given, in one step no interruption splits;
 * `save` makes sure the item is still this process's right before it writes. With `ifMatch`, the
 * item read under the lease must still be the one it names, or nothing changes.
 */
export const mutateItem = Effect.fn("items.mutateItem")(function* <E, R, E2 = never, R2 = never>(
  id: string,
  change: (doc: ItemDoc, item: Item) => Effect.Effect<ItemDoc, E, R>,
  commit: (
    save: Effect.Effect<void, Conflict | WorkspaceError>,
  ) => Effect.Effect<void, E2 | Conflict | WorkspaceError, R2> = (save) => save,
  ifMatch?: IfMatch,
) {
  const ws = yield* Workspace;

  return yield* withItemLease("item", { id }, (lease) =>
    Effect.gen(function* () {
      const item = yield* getItem(id);
      yield* checkMatch(ifMatch, "item", ownerOf(item), item.revision);
      const next = yield* change(item.doc, item);

      if (next === item.doc) return item;
      const updated = yield* nowIso;

      const held = lease.check.pipe(
        Effect.catchTag("LockLost", () =>
          Effect.fail(
            new Conflict({
              message:
                "Another process took this item over while Cutfac was saving it, so nothing was saved. Try again.",
            }),
          ),
        ),
      );

      const save = Effect.andThen(
        held,
        ws.writeYaml(`${item.dir}/${ITEM_FILE}`, ItemDoc, { ...next, updated }),
      );

      yield* Effect.uninterruptible(commit(save));

      return yield* getItem(id);
    }),
  );
});

/** Replace one feedback entry, failing if the item has none with that id. */
export const updateFeedback = (
  doc: ItemDoc,
  itemId: string,
  feedbackId: string,
  change: (entry: Feedback) => Feedback,
): Effect.Effect<ItemDoc, NotFound> =>
  doc.feedback.some((entry) => entry.id === feedbackId)
    ? Effect.succeed({
        ...doc,
        feedback: doc.feedback.map((entry) => (entry.id === feedbackId ? change(entry) : entry)),
      })
    : Effect.fail(new NotFound({ message: `Feedback ${feedbackId} not found on ${itemId}` }));

export type Decision = NonNullable<Feedback["decision"]>;

const VERDICTS: Record<Decision, string> = {
  approved: "Approved",
  restored: "Rolled back to before",
};

/** Record the user's verdict on an edit result, closing the request if it was still open. */
export const withDecision = (entry: Feedback, decision: Decision, at: string): Feedback => ({
  ...(entry.status === "open"
    ? { ...entry, status: "resolved", resolution: VERDICTS[decision], resolvedAt: at }
    : entry),
  decision,
});

export function findFeedback(item: Item, feedbackId: string): Effect.Effect<Feedback, NotFound> {
  const entry = item.doc.feedback.find((candidate) => candidate.id === feedbackId);

  return entry === undefined
    ? Effect.fail(new NotFound({ message: `Feedback ${feedbackId} not found on ${item.id}` }))
    : Effect.succeed(entry);
}

/** Patch an item; `before` is the doc the patch was applied to, as read under the item's lease. */
export const patchItem = Effect.fn("items.patchItem")(function* (
  id: string,
  patch: ItemPatch,
  ifMatch?: IfMatch,
) {
  const { sources, ...fields } = patch;
  const cleaned = sources === undefined ? undefined : yield* cleanSources(sources);
  const seen = yield* Ref.make(Option.none<ItemDoc>());

  const item = yield* mutateItem(
    id,
    (doc) =>
      Effect.as(Ref.set(seen, Option.some(doc)), {
        ...doc,
        ...fields,
        sources: cleaned ?? doc.sources,
      }),
    undefined,
    ifMatch,
  );

  return { before: Option.getOrElse(yield* Ref.get(seen), () => item.doc), item };
});

export const updateItem = Effect.fn("items.updateItem")(function* (id: string, patch: ItemPatch) {
  return (yield* patchItem(id, patch)).item;
});

export const feedbackMessage = Effect.fn("items.feedbackMessage")(function* (
  id: string,
  input: FeedbackInput,
  messageId: string,
  admitted?: CheckedPointers,
) {
  const body = input.body.trim();

  if (body === "") return yield* new InvalidRequest({ message: "Feedback needs a message" });

  const ws = yield* Workspace;
  const attachments = yield* checkAttachments(itemDir(ws, id), input.attachments);
  const pointed = admitted ?? (yield* checkItemPointers(id, input.pointers));

  return {
    id: messageId,
    at: yield* nowIso,
    body,
    media: input.media,
    timecode: input.timecode,
    end: input.end,
    region: input.region,
    attachments,
    ...Struct.omit(pointed, ["staged"]),
  };
});

/**
 * Append a comment or edit request; `waiting` lines it up for the board's agent. An approved item
 * goes back to review. Its attachments are admitted here, before the item is locked, unless
 * `admitted` already holds them. The item is named as its folder is on disk. The parts' files are
 * staged before the item is locked; its id is picked under the lock, and the files move into the
 * request's folder as it is saved. A request sent before is found by its key before `ifMatch` is
 * checked, so a retry still finds what its first send saved.
 */
export const addFeedback = Effect.fn("items.addFeedback")(function* (
  id: string,
  input: FeedbackInput,
  waiting?: AgentPick,
  context?: EditContext,
  preparedCanvas?: CanvasRequest,
  startAtAcceptance: boolean = false,
  admitted?: CheckedPointers,
  notesKept: boolean = false,
  ifMatch?: IfMatch,
) {
  yield* requireItemDir(id);
  const owner = Option.getOrElse(yield* itemOnDisk(id), () => id);

  const admission: Admission =
    admitted !== undefined || !hasItemPointers(input)
      ? Result.succeed(admitted ?? {})
      : yield* admitAttachments(owner, input);

  if (Result.isFailure(admission)) return admission.failure;
  const checked = admission.success;
  const dir = itemDir(yield* Workspace, owner);

  const addTo =
    (files: RequestFiles, staged: ReadonlyArray<StagedPart>) => (doc: ItemDoc, current: Item) =>
      Effect.gen(function* () {
        if (Option.isSome(feedbackForKey(current, input.requestKey))) return doc;
        yield* checkMatch(ifMatch, "item", ownerOf(current), current.revision);
        const kept = notesKept ? yield* keptObservations(owner) : [];
        const shot = input.shot === undefined ? undefined : yield* storedShot(current, input.shot);

        const canvas =
          preparedCanvas ??
          (input.canvas === undefined
            ? undefined
            : yield* prepareCanvasRequest(owner, input.canvas));

        const feedbackId = yield* newRequestId(dir, doc, files, shortId);
        const pointed = withEvidence(checked, feedbackId, staged);
        const message = yield* feedbackMessage(owner, input, feedbackId, pointed);

        const entry: Feedback = {
          ...message,
          keptObservations: kept.length === 0 ? undefined : kept,
          author: input.author ?? "you",
          storyboard: input.storyboard,
          creative: input.creative,
          shot,
          canvas,
          requestKey: input.requestKey,
          locale: input.locale,
          variants:
            input.variants === undefined || input.variants < 2
              ? undefined
              : { wanted: input.variants, media: input.media, saved: [] },
          waiting: waiting?.agent,
          model: waiting?.model,
          effort: waiting?.effort,
          context,
          baseline: startAtAcceptance ? message.at : undefined,
          status: "open",
        };

        const added: ItemDoc = {
          ...doc,
          title:
            doc.feedback[0]?.creative?.placeholder === doc.title
              ? (input.creative?.plan?.title ??
                input.creative?.outline?.title ??
                (input.creative?.ideas?.length === 1
                  ? input.creative.ideas[0]?.title
                  : undefined) ??
                doc.title)
              : doc.title,
          feedback: [...doc.feedback, entry],
          status: doc.status === "done" ? "review" : doc.status,
        };

        return startAtAcceptance ? withAnswers(added, feedbackId, message.at) : added;
      });

  return yield* storingRequest(checked, (files) =>
    Effect.gen(function* () {
      const staged = yield* stagePointerEvidence(files, checked);
      const item = yield* mutateItem(owner, addTo(files, staged), committing(dir, files, staged));
      const stored = yield* Ref.get(files.committed);
      const key = stored ? undefined : input.requestKey;
      const { feedback } = feedbackForRequest(item, key, item.doc.feedback.at(-1)!);

      return { item, feedback, ...(!stored && { duplicate: true as const }) };
    }),
  );
});

/**
 * Resolve an open request. One already resolved or decided keeps that resolution, such as the
 * user's when an agent finishes after them; the running agent's suggestion still attaches.
 */
export const resolveFeedback = (
  id: string,
  feedbackId: string,
  resolution: string,
  suggestion?: string,
  options?: { readonly ifMatch?: IfMatch; readonly runId?: string },
) =>
  Effect.flatMap(nowIso, (resolvedAt) =>
    mutateItem(
      id,
      (doc, item) =>
        Effect.gen(function* () {
          const entry = yield* findFeedback(item, feedbackId);

          if (
            options?.runId !== undefined &&
            (entry.run?.id !== options.runId || entry.run.status !== "running")
          )
            return doc;
          const prompt = suggestedPrompt(suggestion);
          const run = entry.run;

          const next =
            run?.status === "running" && Option.isSome(prompt)
              ? { ...entry, run: { ...run, suggestion: prompt.value } }
              : entry;

          if (entry.status !== "open" || entry.decision !== undefined)
            return next === entry ? doc : yield* updateFeedback(doc, id, feedbackId, () => next);

          return yield* updateFeedback(doc, id, feedbackId, () => ({
            ...Struct.omit(next, ["waiting", "model", "effort"]),
            status: "resolved",
            resolution,
            resolvedAt,
          }));
        }),
      undefined,
      options?.ifMatch,
    ),
  );

/** The agent's run on the request ended with it still open: it asked the user and waits. */
export const asksUser = (f: Feedback) =>
  f.status === "open" &&
  f.decision === undefined &&
  f.waiting === undefined &&
  f.run?.status === "done";

const asked = (doc: ItemDoc, feedbackId: string) =>
  doc.feedback.filter((f) => f.id !== feedbackId && asksUser(f));

/**
 * A new request is the user's answer to what the agent asked: the requests that waited on it are
 * settled, and the new one says which it answers, the latest, so its prompt can carry the question.
 */
function withAnswers(doc: ItemDoc, feedbackId: string, resolvedAt: string): ItemDoc {
  const questions = asked(doc, feedbackId);
  const answers = questions.at(-1)?.id;

  if (answers === undefined) return doc;

  const answer = (entry: Feedback): Feedback => {
    if (entry.id === feedbackId) return { ...entry, answers };

    return questions.includes(entry)
      ? { ...entry, status: "resolved", resolution: "Answered in a later request", resolvedAt }
      : entry;
  };

  return { ...doc, feedback: doc.feedback.map(answer) };
}

export const answerQuestions = (item: Item, feedbackId: string) =>
  asked(item.doc, feedbackId).length === 0
    ? Effect.succeed(item)
    : Effect.flatMap(nowIso, (resolvedAt) =>
        mutateItem(item.id, (doc) => Effect.succeed(withAnswers(doc, feedbackId, resolvedAt))),
      );

export interface OpenFeedback {
  readonly item: string;
  readonly title: string;
  readonly feedback: Feedback;
}

export const openFeedback = Effect.fn("items.openFeedback")(function* () {
  const items = yield* listItems();

  return items.flatMap((item) =>
    item.doc.feedback.flatMap((feedback): OpenFeedback[] =>
      feedback.status === "open" ? [{ item: item.id, title: item.doc.title, feedback }] : [],
    ),
  );
});
