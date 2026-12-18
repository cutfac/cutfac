import { Effect, Option } from "effect";

import { writeReviewedFilm } from "./compositionReview.ts";
import {
  encodeFilm,
  matchesRevision,
  rememberRevision,
  type Revision,
} from "./compositionRevision.ts";
import { Conflict } from "./errors.ts";
import type { HistoryDoc, MediaVersion } from "./historySchema.ts";
import { mutateHistory, pushEntry } from "./historyStore.ts";
import { type Item, shortId } from "./items.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";

export interface RevisionEdit {
  readonly base?: Revision;
  readonly cause: "edit" | "restore" | "outside";
  readonly feedbackId?: string | undefined;
  readonly variant?: string | undefined;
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

export const commitRevision = Effect.fn("composition.commitRevision")(function* (
  item: Item,
  before: Option.Option<Revision>,
  next: Revision,
  edit?: RevisionEdit,
  saved?: { text: string; feedbackId: string | undefined },
) {
  const media = next.film.output;

  const request = item.doc.feedback.findLast(
    (f) =>
      (saved?.feedbackId === undefined || f.id === saved.feedbackId) &&
      f.status === "open" &&
      f.waiting === undefined &&
      ((f.context?.beforeRevision !== undefined && f.media === media) ||
        (f.media === undefined && (f.variants?.media ?? media) === media)),
  );

  const pending = edit === undefined && (request?.variants?.wanted ?? 1) > 1;
  const text = saved?.text ?? (yield* encodeFilm(next.film).pipe(Effect.orDie));

  const origin =
    edit?.feedbackId !== undefined
      ? item.doc.feedback.find((f) => f.id === edit.feedbackId)
      : edit === undefined
        ? request
        : undefined;

  const write = writeReviewedFilm(
    item,
    before,
    next,
    text,
    edit?.cause === "restore" ? undefined : origin?.context?.beforeRevision,
  );

  if (pending) {
    yield* rememberRevision(item, next);

    return yield* write;
  }

  yield* mutateHistory(item, (doc, save) =>
    Effect.gen(function* () {
      const base = Option.isSome(before) ? yield* captureDraft(item, doc, before.value) : doc;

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
