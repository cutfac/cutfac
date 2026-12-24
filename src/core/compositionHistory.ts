import { Effect, Option, Schema } from "effect";

import { writeReviewedFilm } from "./compositionReview.ts";
import {
  encodeFilm,
  InvalidModel,
  matchesRevision,
  rememberRevision,
  type Revision,
} from "./compositionRevision.ts";
import { Conflict } from "./errors.ts";
import type { HistoryDoc, MediaVersion } from "./historySchema.ts";
import { mutateHistory, pushEntry, readHistory } from "./historyStore.ts";
import { type Item, shortId, mutateItem, updateFeedback } from "./items.ts";
import { isPlanning } from "./planningResult.ts";
import type { Feedback } from "./schema.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

export interface RevisionEdit {
  readonly base?: Revision;
  readonly cause: "edit" | "restore" | "outside";
  readonly feedbackId?: string | undefined;
  readonly variant?: string | undefined;
  readonly part?: { readonly start: number; readonly end: number } | undefined;
  readonly master?: string | undefined;
}

const withRevision = Effect.fnUntraced(function* (
  item: Item,
  doc: HistoryDoc,
  revision: Revision,
  edit: RevisionEdit,
) {
  const ws = yield* Workspace;
  const media = revision.film.output;
  const file = yield* rememberRevision(item, revision);
  const from = doc.heads[media]?.version;
  const head = doc.versions.find((v) => v.id === from);

  if (head?.revision === revision.revision && edit.variant === undefined) return doc;

  const saved: MediaVersion = {
    id: yield* shortId,
    media,
    file,
    revision: revision.revision,
    master: edit.master,
    at: yield* nowIso,
    size: (yield* ws.stat(`${item.dir}/${file}`)).size,
    cause: from === undefined ? "original" : edit.cause,
    feedbackId: edit.feedbackId,
    variant: edit.variant,
    part: edit.part,
  };

  const next: HistoryDoc = {
    ...doc,
    versions: [...doc.versions, saved],
    heads: { ...doc.heads, [media]: { version: saved.id, size: saved.size, mtime: -1 } },
  };

  if (from === undefined) return next;

  return pushEntry(next, {
    kind: "media",
    id: yield* shortId,
    at: saved.at,
    media,
    from,
    to: saved.id,
    cause: edit.cause,
    feedbackId: edit.feedbackId,
  });
});

export const captureDraft = Effect.fn("composition.captureDraft")(function* (
  item: Item,
  doc: HistoryDoc,
  revision: Revision,
  edit: RevisionEdit = { cause: "outside" },
) {
  const media = revision.film.output;
  const previous = doc.versions.find((v) => v.id === doc.heads[media]?.version);

  if (
    Object.values(revision.assets).includes("missing") ||
    (previous?.revision !== undefined &&
      (yield* matchesRevision(item, revision, previous.revision)))
  )
    return doc;

  return yield* withRevision(item, doc, revision, edit);
});

export const trackDraft = Effect.fn("composition.trackDraft")(function* (
  item: Item,
  revision: Revision,
  edit?: RevisionEdit,
) {
  yield* mutateHistory(item, (doc, save) =>
    Effect.gen(function* () {
      const updated = yield* captureDraft(item, doc, revision, edit);

      if (updated !== doc) yield* save(updated);
    }),
  );
});

const reviewBase = Effect.fn("composition.reviewBase")(function* (
  item: Item,
  request: Feedback,
  previous: Revision,
) {
  const before = request.context?.beforeRevision;

  if (before === undefined || before === previous.revision) return before;

  const history = yield* readHistory(item);
  const current = history.heads[previous.film.output]?.version;
  const head = history.versions.find((v) => v.id === current);

  if (head?.revision !== previous.revision || head.feedbackId === request.id) return before;

  yield* mutateItem(item.id, (doc) =>
    updateFeedback(doc, item.id, request.id, (entry) => ({
      ...entry,
      context: {
        ...entry.context,
        before: head.file,
        beforeRevision: previous.revision,
        master: head.master ?? entry.context?.master,
      },
    })),
  );

  return previous.revision;
});

export const openRequest = (item: Item, media: string, feedbackId?: string) =>
  item.doc.feedback.findLast(
    (f) =>
      (feedbackId === undefined || f.id === feedbackId) &&
      f.status === "open" &&
      !isPlanning(f) &&
      f.waiting === undefined &&
      ((f.context?.beforeRevision !== undefined && f.media === media) ||
        (f.media === undefined && (f.variants?.media ?? media) === media)),
  );

export const commitRevision = Effect.fn("composition.commitRevision")(function* (
  item: Item,
  before: Option.Option<Revision>,
  next: Revision,
  edit?: RevisionEdit,
  saved?: { text: string; feedbackId: string | undefined },
) {
  const media = next.film.output;
  const request = openRequest(item, media, saved?.feedbackId);

  const pending = edit === undefined && (request?.variants?.wanted ?? 1) > 1;
  const text = saved?.text ?? (yield* encodeFilm(next.film).pipe(Effect.orDie));

  const origin =
    edit?.feedbackId !== undefined
      ? item.doc.feedback.find((f) => f.id === edit.feedbackId)
      : edit === undefined
        ? request
        : undefined;

  const restore = edit?.cause === "restore";

  const baseline =
    edit === undefined && request !== undefined && Option.isSome(before)
      ? yield* reviewBase(item, request, before.value)
      : restore
        ? undefined
        : origin?.context?.beforeRevision;

  const write = writeReviewedFilm(item, before, next, text, baseline, restore);

  if (pending) {
    yield* rememberRevision(item, next);

    return yield* write;
  }

  yield* mutateHistory(item, (doc, save) =>
    Effect.gen(function* () {
      const base = Option.isSome(before)
        ? yield* captureDraft(item, doc, before.value).pipe(
            Effect.catchIf(Schema.is(InvalidModel), () => Effect.succeed(doc)),
          )
        : doc;

      const changed = yield* withRevision(
        item,
        base,
        next,
        edit ?? { cause: "edit", feedbackId: request?.id },
      );

      if (changed === doc) return yield* write;
      yield* save(changed).pipe(
        Effect.andThen(write.pipe(Effect.onError(() => Effect.ignore(save(doc))))),
        Effect.uninterruptible,
      );
    }),
  );
});

export const savedMaster = (digest: string) => `history/compositions/${digest}.mp4`;

export const retainMaster = Effect.fn("composition.retainMaster")(function* (
  item: Item,
  file: string,
  digest: string,
) {
  const ws = yield* Workspace;
  const master = savedMaster(digest);
  const dest = `${item.dir}/${master}`;

  if (!(yield* ws.exists(dest))) {
    yield* ws.safeDirectory(`${item.dir}/history/compositions`);
    yield* ws.importFile(yield* ws.regularFile(file), dest);
  }

  yield* ws.regularFile(dest);

  if ((yield* ws.digest(dest)) !== digest)
    return yield* new Conflict({ message: "The saved video no longer matches this export." });

  return master;
});

export const recordPublished = Effect.fn("composition.recordPublished")(function* (
  item: Item,
  doc: Revision,
) {
  const ws = yield* Workspace;
  const media = doc.film.output;
  yield* mutateHistory(item, (history, save) =>
    Effect.gen(function* () {
      const next = yield* captureDraft(item, history, doc, { cause: "edit" });
      const head = next.heads[media];

      if (head === undefined) return;

      if (next === history) yield* rememberRevision(item, doc);
      const file = `${item.dir}/${media}`;
      const master = yield* retainMaster(item, file, yield* ws.digest(file));
      yield* save({
        ...next,
        versions: next.versions.map((v) => (v.id === head.version ? { ...v, master } : v)),
      });
    }),
  );
});
