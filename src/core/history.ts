import { Effect, Option, type Types } from "effect";

import { captureDraft } from "./compositionHistory.ts";
import { currentRevision } from "./compositionRevision.ts";
import { liveComposition, withFilmLock } from "./compositionStore.ts";
import { pruneVersions, verdictOn } from "./editVariants.ts";
import { Conflict, InvalidRequest, NotFound, type WorkspaceError } from "./errors.ts";
import { capture, putVersion, versionOf } from "./historyMedia.ts";
import {
  DETAIL_FIELDS,
  type DetailField,
  type DetailValues,
  type HistoryDoc,
  type HistoryEntry,
  madeBy,
  type MediaVersion,
  type VersionCause,
} from "./historySchema.ts";
import { loadHistory, mutateHistory, pushEntry, type SaveHistory } from "./historyStore.ts";
import { type IfMatch, NO_REVISION, checkMatch, ownerOf, staleRevision } from "./itemRevision.ts";
import { type Decision, type Item, getItem, mutateItem, patchItem, shortId } from "./items.ts";
import { runIsLive } from "./runOwnership.ts";
import { type Feedback, type ItemDoc, type ItemPatch, type ItemStatus } from "./schema.ts";
import { nowIso } from "./time.ts";
import type { Workspace } from "./workspace.ts";

interface DetailSource {
  readonly title?: string | undefined;
  readonly status?: ItemStatus | undefined;
  readonly hook?: string | null | undefined;
  readonly notes?: string | null | undefined;
}

const valueOf = (source: DetailSource, field: DetailField) => source[field] ?? null;

function pickDetails(source: DetailSource, fields: ReadonlySet<DetailField>): DetailValues {
  const values: Types.Mutable<DetailValues> = {};

  if (fields.has("title") && source.title !== undefined) values.title = source.title;

  if (fields.has("status") && source.status !== undefined) values.status = source.status;

  if (fields.has("hook")) values.hook = source.hook ?? null;

  if (fields.has("notes")) values.notes = source.notes ?? null;

  return values;
}

const optionalField = (value: string | null | undefined, current: string | undefined) =>
  value === undefined ? current : (value ?? undefined);

export function applyDetails(doc: ItemDoc, values: DetailValues): ItemDoc {
  return {
    ...doc,
    title: values.title ?? doc.title,
    status: values.status ?? doc.status,
    hook: optionalField(values.hook, doc.hook),
    notes: optionalField(values.notes, doc.notes),
  };
}

/** The fields of `target` that still hold `expected`. A field changed since is left alone. */
export function stillAt(doc: ItemDoc, expected: DetailValues, target: DetailValues): DetailValues {
  const fields = DETAIL_FIELDS.filter(
    (field) => target[field] !== undefined && valueOf(expected, field) === valueOf(doc, field),
  );

  return pickDetails(target, new Set(fields));
}

/**
 * Update item fields and record the change so it can be undone. With `ifMatch`, the item must
 * still be the one it names, checked under its lease before anything is written.
 */
export const updateDetails = Effect.fn("history.updateDetails")(function* (
  id: string,
  patch: ItemPatch,
  ifMatch?: IfMatch,
) {
  const located = yield* getItem(id);

  const updated = yield* mutateHistory(located, (history, save) =>
    Effect.gen(function* () {
      const { before, item } = yield* patchItem(id, patch, ifMatch);

      const changed = new Set(
        DETAIL_FIELDS.filter((field) => valueOf(before, field) !== valueOf(item.doc, field)),
      );

      if (changed.size === 0) return item;

      const entry: HistoryEntry = {
        kind: "details",
        id: yield* shortId,
        at: yield* nowIso,
        before: pickDetails(before, changed),
        after: pickDetails(item.doc, changed),
      };

      yield* save(pushEntry(history, entry));

      return item;
    }),
  );

  if (patch.status !== "done") return updated;

  return yield* pruneVersions(id, { owner: ownerOf(updated) }).pipe(
    Effect.catchTags({
      StaleRevision: () =>
        Effect.fail(
          new Conflict({
            message: "The video was marked Done, but another video took its place before cleanup.",
          }),
        ),
      Conflict: () =>
        Effect.fail(
          new Conflict({
            message:
              "The video was marked Done, but cleanup of its saved versions could not finish.",
          }),
        ),
    }),
  );
});

// ---------------------------------------------------------------------------------------------
// Undo and redo

type Direction = "undo" | "redo";

export const ACTIVE_RUN_CONFLICT = "An agent is working on this item; wait for it or stop it first";

export const itemHasLiveRun = Effect.fn("history.itemHasLiveRun")(function* (item: Item) {
  for (const { run } of item.doc.feedback) {
    if (run?.owned === true && (yield* runIsLive(run))) return true;
  }

  return false;
});

export const checkNoLiveRun = Effect.fn("history.checkNoLiveRun")(function* (item: Item) {
  if (yield* itemHasLiveRun(item)) return yield* new Conflict({ message: ACTIVE_RUN_CONFLICT });
});

type Before = (
  item: Item,
) => Effect.Effect<void, WorkspaceError | Conflict | NotFound | InvalidRequest, Workspace>;

/** The verdict on a request that matches the side of it now in the file. */
const VERDICTS: Record<Direction, Partial<Record<VersionCause, Decision>>> = {
  undo: { edit: "restored", restore: "approved" },
  redo: { edit: "approved", restore: "restored" },
};

/** Record the verdict on a request about `media` that leaves its file holding `file`. */
const decide = Effect.fnUntraced(function* (
  item: Item,
  feedbackId: string,
  media: string,
  decision: Decision,
  file = "",
  variant?: string,
  revision?: string,
  part?: { readonly start: number; readonly end: number },
) {
  const now = yield* nowIso;

  // Only the request about this media file gets a verdict; a request about the whole item can
  // change several files.
  const decided = (f: Feedback) => f.id === feedbackId && (f.media ?? f.variants?.media) === media;

  yield* mutateItem(item.id, (current) =>
    Effect.succeed({
      ...current,
      feedback: current.feedback.map((f) =>
        decided(f) ? verdictOn(f, decision, file, now, variant, revision, part) : f,
      ),
    }),
  );
});

const applyEntry = Effect.fnUntraced(function* (
  item: Item,
  doc: HistoryDoc,
  entry: HistoryEntry,
  direction: Direction,
) {
  if (entry.kind === "details") {
    const [expected, target] =
      direction === "undo" ? [entry.after, entry.before] : [entry.before, entry.after];

    yield* mutateItem(item.id, (current) => {
      const values = stillAt(current, expected, target);

      return Effect.succeed(
        Object.keys(values).length > 0 ? applyDetails(current, values) : current,
      );
    });

    return doc;
  }

  const landing = direction === "undo" ? entry.from : entry.to;
  const next = yield* putVersion(item, doc, landing);
  const decision = VERDICTS[direction][entry.cause];

  if (entry.feedbackId !== undefined && decision !== undefined) {
    const landed = versionOf(next, landing);
    yield* decide(
      item,
      entry.feedbackId,
      entry.media,
      decision,
      landed?.file,
      landed?.feedbackId === entry.feedbackId ? landed.variant : undefined,
      landed?.revision,
      landed?.feedbackId === entry.feedbackId ? landed.part : undefined,
    );
  }

  return next;
});

/** Undo or redo until the first `target` entries are applied, saving each step as it lands. */
const travel = Effect.fnUntraced(function* (
  item: Item,
  start: HistoryDoc,
  target: number,
  save: SaveHistory,
) {
  let doc = start;

  while (doc.cursor !== target) {
    const direction: Direction = doc.cursor > target ? "undo" : "redo";
    const index = direction === "undo" ? doc.cursor - 1 : doc.cursor;
    const entry = doc.entries[index];

    if (entry === undefined) break;
    const applied = yield* applyEntry(item, doc, entry, direction);
    doc = { ...applied, cursor: direction === "undo" ? index : index + 1 };
    yield* save(doc);
  }
});

const filmRevision = (item: Item) =>
  Effect.map(currentRevision(item), (film) =>
    Option.match(film, { onNone: () => NO_REVISION, onSome: (live) => live.revision }),
  );

/**
 * Change an item's history, with tracked media changed outside a request saved as entries first.
 * With `ifMatch`, the item, history and composition must still be the ones it names before
 * anything is captured. Returns the item afterwards.
 */
const mutateSynced = Effect.fnUntraced(function* <E, R>(
  id: string,
  ifMatch: IfMatch | undefined,
  change: (item: Item, doc: HistoryDoc, save: SaveHistory) => Effect.Effect<void, E, R>,
  before?: Before,
) {
  const located = yield* getItem(id);

  yield* withFilmLock(
    located,
    mutateHistory(located, (doc, save, revision) =>
      Effect.gen(function* () {
        const item = yield* getItem(id);

        if (before !== undefined) yield* before(item);
        const owner = ownerOf(item);

        if (ifMatch !== undefined) {
          yield* checkMatch(ifMatch, "history", owner, revision);
          yield* checkMatch(ifMatch, "film", owner, yield* filmRevision(item));
        }

        const tracked = Object.keys(doc.heads).map((media) => ({ media }));

        const current = doc.versions.some((v) => v.revision !== undefined)
          ? yield* liveComposition(item)
          : Option.none();

        const draft = Option.isSome(current) ? current.value : undefined;

        const versions =
          draft !== undefined &&
          item.doc.feedback.some(
            (f) =>
              f.status === "open" &&
              f.waiting === undefined &&
              (f.variants?.wanted ?? 1) > 1 &&
              (f.media ?? f.variants?.media ?? draft.film.output) === draft.film.output,
          );

        const synced =
          draft !== undefined && !versions ? yield* captureDraft(item, doc, draft) : doc;

        const next = yield* capture(item, synced, tracked, { cause: "outside" });

        if (next !== doc) yield* save(next);

        return yield* change(item, next, save);
      }),
    ),
  );

  return yield* getItem(id);
});

/** The step Undo or Redo is about to take must be the one the user saw, `expected`. */
const expectEntry = Effect.fnUntraced(function* (
  item: Item,
  next: HistoryEntry | undefined,
  expected: string | undefined,
) {
  if (expected === undefined || next?.id === expected) return;

  return yield* staleRevision("history", (yield* loadHistory(item)).revision);
});

export const undo = Effect.fn("history.undo")(
  (id: string, ifMatch?: IfMatch, entry?: string, before?: Before) =>
    mutateSynced(
      id,
      ifMatch,
      (item, doc, save) =>
        Effect.gen(function* () {
          yield* expectEntry(item, doc.entries[doc.cursor - 1], entry);

          if (doc.cursor === 0) return yield* new InvalidRequest({ message: "Nothing to undo" });
          yield* travel(item, doc, doc.cursor - 1, save);
        }),
      before,
    ),
);

export const redo = Effect.fn("history.redo")(
  (id: string, ifMatch?: IfMatch, entry?: string, before?: Before) =>
    mutateSynced(
      id,
      ifMatch,
      (item, doc, save) =>
        Effect.gen(function* () {
          yield* expectEntry(item, doc.entries[doc.cursor], entry);

          if (doc.cursor >= doc.entries.length)
            return yield* new InvalidRequest({ message: "Nothing to redo" });
          yield* travel(item, doc, doc.cursor + 1, save);
        }),
      before,
    ),
);

/**
 * Put an earlier version back in its media file, as a new version and a change that can be undone.
 * A version a request put in leaves the request decided as it was then.
 */
export const restoreVersion = Effect.fn("history.restoreVersion")(
  (id: string, versionId: string, ifMatch?: IfMatch, before?: Before) =>
    mutateSynced(
      id,
      ifMatch,
      (item, doc, save) =>
        Effect.gen(function* () {
          const picked = versionOf(doc, versionId);

          if (picked === undefined) {
            return yield* new NotFound({ message: `Version ${versionId} not found on ${id}` });
          }

          const head = doc.heads[picked.media];

          if (versionOf(doc, head?.version)?.file === picked.file) return;

          const made = madeBy(doc.versions, picked);

          const version: MediaVersion = {
            id: yield* shortId,
            media: picked.media,
            file: picked.file,
            revision: picked.revision,
            master: picked.master,
            at: yield* nowIso,
            size: picked.size,
            cause: "version",
            part: made.part,
            source: picked.id,
          };

          const placed = yield* putVersion(
            item,
            { ...doc, versions: [...doc.versions, version] },
            version.id,
          );

          yield* save(
            head === undefined
              ? placed
              : pushEntry(placed, {
                  kind: "media",
                  id: yield* shortId,
                  at: version.at,
                  media: picked.media,
                  from: head.version,
                  to: version.id,
                  cause: "version",
                }),
          );

          const decision = made.cause === undefined ? undefined : VERDICTS.redo[made.cause];

          if (made.feedbackId !== undefined && decision !== undefined) {
            yield* decide(
              item,
              made.feedbackId,
              made.media,
              decision,
              picked.file,
              made.variant,
              version.revision,
              made.part,
            );
          }
        }),
      before,
    ),
);
