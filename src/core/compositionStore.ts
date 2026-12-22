import { Effect, Option, Result, Schema } from "effect";

import { ADOPTION_CHANGED, adoptedPlan, checkAdoptedFilm, checkAdoptionCuts } from "./adoption.ts";
import { applyClipCommand, type ClipCommand } from "./clipCommands.ts";
import {
  Composition,
  FrameRange,
  MAX_COMPOSITION_BYTES,
  changedRanges,
  type LiveComposition,
} from "./composition.ts";
import { commitRevision, openRequest, type RevisionEdit } from "./compositionHistory.ts";
import { patchScenes, type ScenePatch } from "./compositionPatch.ts";
import { reviewChanges, writeReviewedFilm } from "./compositionReview.ts";
import {
  directory,
  currentRevision,
  type FilmFolder,
  prepareRevision,
  encodeFilm,
  filmFrom,
  sourceFile,
  matchesRevision,
  openRevision,
} from "./compositionRevision.ts";
import { matchesSelection } from "./compositionSelection.ts";
import { checkReplacement, editableSource } from "./compositionSource.ts";

export { describeFilm, encodeFilm, loadFilm, sourceFile } from "./compositionRevision.ts";

import { Conflict, type CutfacError, InvalidRequest, StaleRevision } from "./errors.ts";
import { byteLength } from "./fileName.ts";
import { readHistory } from "./historyStore.ts";
import { withItemLock } from "./itemLock.ts";
import { NO_REVISION, staleRevision } from "./itemRevision.ts";
import { getItem, type Item } from "./items.ts";
import { applyArtwork, resizedArtwork } from "./styleFrameStore.ts";
import { Workspace, type FileStat } from "./workspace.ts";

const Stamp = Schema.Struct({ size: Schema.Int, mtime: Schema.Finite });

const Snapshot = Schema.fromJsonString(
  Schema.Struct({
    film: Composition,
    revision: Schema.String,
    assets: Schema.Record(Schema.String, Schema.String),
    master: Stamp,
    changes: Schema.optionalKey(Schema.Array(FrameRange)),
    digest: Schema.String,
    plan: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);

type Snapshot = typeof Snapshot.Type;

const latest = (item: FilmFolder) => `${directory(item)}/latest.json`;

const firstDraft = (item: FilmFolder) => `${directory(item)}/first.json`;

const readSnapshot = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(file))) return Option.none<Snapshot>();

  yield* ws.regularFile(file);

  return yield* ws
    .readText(file)
    .pipe(Effect.flatMap(Schema.decodeEffect(Snapshot)), Effect.option);
});

const sameFilm = Schema.toEquivalence(Composition);

export const liveComposition = Effect.fn("composition.live")(function* (item: FilmFolder) {
  const ws = yield* Workspace;
  const loaded = yield* currentRevision(item);

  if (Option.isNone(loaded)) return Option.none<LiveComposition>();
  const current = loaded.value;
  const { film } = current;

  const [previous, review] = yield* Effect.all(
    [readSnapshot(latest(item)), reviewChanges(item, current)],
    { concurrency: 2 },
  );

  if (Option.isNone(previous)) {
    if (Option.isSome(review))
      return Option.some<LiveComposition>({ ...current, changes: review.value, published: false });
    const draft = firstDraft(item);

    const before = (yield* ws.exists(draft))
      ? yield* Effect.option(filmFrom(draft))
      : Option.none<Composition>();

    const changes = Option.isSome(before) ? changedRanges(before.value, film) : [];

    return Option.some<LiveComposition>({ ...current, changes, published: false });
  }

  const saved = previous.value;

  const replaced = new Set<string>();

  for (const [path, stamp] of Object.entries(current.assets)) {
    if (stamp === saved.assets[path]) continue;
    const expected = saved.content?.[path];

    if (
      stamp === "missing" ||
      expected === undefined ||
      expected !== (yield* ws.digest(`${item.dir}/${path}`))
    )
      replaced.add(path);
  }

  const published =
    (saved.revision === current.revision || (replaced.size === 0 && sameFilm(saved.film, film))) &&
    Option.contains(
      yield* ws.digest(`${item.dir}/${film.output}`).pipe(Effect.option),
      saved.digest,
    );

  const sinceExport = published ? [] : changedRanges(saved.film, film, replaced);
  const changes = Option.getOrElse(review, () => (published ? (saved.changes ?? []) : sinceExport));

  return Option.some<LiveComposition>({ ...current, changes, sinceExport, published });
});

export function withFilmLock<A, E, R>(item: Pick<Item, "id">, work: Effect.Effect<A, E, R>) {
  return withItemLock("composition", item, work);
}

const writeFilm = Effect.fn("composition.saveFilm")(function* (
  item: Item,
  input: Composition | ScenePatch | ClipCommand,
  expected: string | undefined,
  edit?: RevisionEdit,
  requestId?: string,
) {
  const ws = yield* Workspace;
  const current = yield* currentRevision(item);
  const revision = Option.getOrUndefined(Option.map(current, (doc) => doc.revision));

  if (revision !== expected) return yield* staleRevision("film", revision ?? NO_REVISION);

  const initial = Option.orElse(current, () => Option.fromUndefinedOr(edit?.base));

  const apply = Effect.fnUntraced(function* (change: ScenePatch | ClipCommand) {
    if (Option.isNone(initial))
      return yield* new InvalidRequest({ message: "Save or open a film first." });
    const doc = initial.value;

    if (change.feedbackId !== undefined && !matchesSelection(item, doc, change.feedbackId, change))
      return yield* new Conflict({
        message: "The selection changed. Call compose with the item id and check its selections.",
      });

    if (!("kind" in change)) return yield* patchScenes(doc.film, change);
    const result = applyClipCommand(doc.film, change);

    if (Result.isFailure(result)) return yield* new InvalidRequest({ message: result.failure });

    return { film: result.success, changes: changedRanges(doc.film, result.success) };
  });

  const { film, changes } = "version" in input ? { film: input, changes: [] } : yield* apply(input);
  const isFilm = "version" in input;

  const owner =
    edit === undefined && !(isFilm && requestId !== undefined)
      ? openRequest(item, film.output, isFilm ? requestId : input.feedbackId)
      : undefined;

  const ownerAdopt = owner?.creative?.kind === "produce" ? owner.creative.adopt : undefined;

  if (owner !== undefined && ownerAdopt !== undefined) {
    const what = isFilm ? "a film without feedbackId" : "a patch or command";

    return yield* new InvalidRequest({
      message: `This request applies only cuts ${ownerAdopt.shots.join(", ")}. Compose the whole film with film and feedbackId ${owner.id} instead of ${what}.`,
    });
  }

  if (Option.isSome(current) && current.value.film.output !== film.output)
    return yield* new InvalidRequest({ message: "Keep this composition's output name." });

  if (Option.isNone(current)) yield* assertOutput(item, film);

  const { text, doc: next } = yield* prepareRevision(item, film).pipe(
    Effect.catchTag("SchemaError", (e) => Effect.fail(new InvalidRequest({ message: e.message }))),
  );

  if (byteLength(text) > MAX_COMPOSITION_BYTES)
    return yield* new InvalidRequest({ message: "composition.json exceeds 512 KiB" });

  if ("kind" in input && input.kind === "replace") yield* checkReplacement(item, next, input);

  const result = { revision: next.revision, changes };

  if (Option.exists(current, (d) => d.revision === next.revision) && edit === undefined)
    return result;

  if (!(yield* ws.exists(latest(item))) && !(yield* ws.exists(firstDraft(item)))) {
    const before = Option.isSome(initial)
      ? yield* encodeFilm(initial.value.film).pipe(Effect.orDie)
      : text;

    yield* ws.safeDirectory(directory(item));
    yield* ws.writeText(firstDraft(item), before);
  }

  yield* ws.safeDirectory(item.dir);
  yield* commitRevision(item, initial, next, edit, {
    text,
    feedbackId: "version" in input ? requestId : input.feedbackId,
  });

  return result;
});

const saveSource = Effect.fnUntraced(function* (
  id: string,
  source: string,
  change: ClipCommand | Composition,
  revision: string,
) {
  const item = yield* getItem(id);
  const base = yield* editableSource(item, source);
  const message = "The source video changed. Open it again.";

  if (base.revision !== revision)
    return yield* new StaleRevision({ message, part: "film", current: base.revision });

  if ("version" in change && change.output !== base.film.output)
    return yield* new Conflict({ message: "Open the latest video before editing it." });

  return yield* writeFilm(item, change, undefined, { cause: "edit", base });
});

export const saveCommand = Effect.fn("composition.saveCommand")(
  function* (
    id: string,
    command: ClipCommand,
    revision: string,
    via: "board" | "agent",
    source?: string,
    before?: Effect.Effect<void, CutfacError, Workspace>,
  ) {
    if (before !== undefined) yield* before;

    if (source !== undefined) return yield* saveSource(id, source, command, revision);

    const item = yield* getItem(id);
    const edit: RevisionEdit | undefined = via === "board" ? { cause: "edit" } : undefined;

    return yield* writeFilm(item, command, revision, edit);
  },
  (effect, id) => withFilmLock({ id }, effect),
);

export const saveSourceFilm = (id: string, source: string, film: Composition, revision: string) =>
  withFilmLock({ id }, saveSource(id, source, film, revision));

/** Caller holds the item's composition lock (withFilmLock). */
export const saveFilmInLock = (
  item: Item,
  film: Composition,
  expected: string | undefined,
  edit?: RevisionEdit,
  before?: Effect.Effect<void, CutfacError, Workspace>,
) =>
  Effect.andThen(
    before ?? Effect.void,
    writeFilm(item, film, expected, edit).pipe(Effect.map((saved) => saved.revision)),
  );

export const saveFilm = (
  item: Item,
  film: Composition,
  expected: string | undefined,
  edit?: RevisionEdit,
  before?: Effect.Effect<void, CutfacError, Workspace>,
) => withFilmLock(item, saveFilmInLock(item, film, expected, edit, before));

export const saveProduction = Effect.fn("composition.saveProduction")(
  function* (
    id: string,
    film: Composition,
    expected: string | undefined,
    feedbackId: string,
    before?: Effect.Effect<void, CutfacError, Workspace>,
  ) {
    if (before !== undefined) yield* before;
    const item = yield* getItem(id);
    const request = item.doc.feedback.find((f) => f.id === feedbackId);

    if (
      request?.status !== "open" ||
      request.waiting !== undefined ||
      request.creative?.kind !== "produce" ||
      (request.media !== undefined && request.media !== film.output) ||
      (request.variants?.media !== undefined && request.variants.media !== film.output)
    )
      return yield* new Conflict({
        message:
          "This production request is no longer open for this film. Check get_item before saving.",
      });

    const { creative } = request;
    const adopt = creative.adopt;

    if (adopt !== undefined) {
      const live = yield* currentRevision(item);

      if (Option.isNone(live)) return yield* new Conflict({ message: ADOPTION_CHANGED });

      if (live.value.revision !== adopt.revision) {
        const history = yield* readHistory(item);

        const own = history.versions.some(
          (version) =>
            version.revision === live.value.revision &&
            version.feedbackId === feedbackId &&
            version.media === live.value.film.output,
        );

        if (!own) return yield* new Conflict({ message: ADOPTION_CHANGED });
      }

      const adopted = creative.plan;

      if (adopted === undefined)
        return yield* new InvalidRequest({ message: "Adopt cuts of the production plan." });

      yield* checkAdoptionCuts(live.value.film, adopted, adopt.shots);
      yield* checkAdoptedFilm(live.value.film, film, adopt.shots);
    }

    const plan = Option.getOrUndefined(adoptedPlan(creative));
    const match = adopt === undefined ? "clip" : "scene";
    const ready = plan !== undefined ? yield* applyArtwork(item, film, plan, match) : film;

    yield* writeFilm(item, ready, expected, undefined, feedbackId);

    return plan === undefined ? [] : resizedArtwork(ready, plan, match);
  },
  (effect, id) => withFilmLock({ id }, effect),
);

export const savePatch = (
  id: string,
  patch: ScenePatch,
  expected: string,
  before?: Effect.Effect<void, CutfacError, Workspace>,
) =>
  withFilmLock(
    { id },
    Effect.andThen(
      before ?? Effect.void,
      Effect.flatMap(getItem(id), (item) => writeFilm(item, patch, expected)),
    ),
  );

export const assertOutput = Effect.fn("composition.assertOutput")(function* (
  item: Item,
  film: Composition,
) {
  const ws = yield* Workspace;
  const dest = `${item.dir}/${film.output}`;

  if (!(yield* ws.exists(dest)))
    return Option.none<FileStat & { digest: string; plan?: string | undefined }>();
  yield* ws.regularFile(dest);
  const stamp = yield* ws.stat(dest);
  const last = yield* readSnapshot(latest(item));

  if (
    Option.isNone(last) ||
    last.value.film.output !== film.output ||
    last.value.master.size !== stamp.size
  ) {
    return yield* new Conflict({
      message:
        "This MP4 is not the last composition export. Keep the source and choose an unused output name.",
    });
  }

  const digest = yield* ws.digest(dest);

  if (last.value.digest !== digest)
    return yield* new Conflict({
      message: "This MP4 was changed outside Cutfac. Preserve it and choose a new output.",
    });

  return Option.some({ ...stamp, digest, plan: last.value.plan });
});

export const publishFilm = Effect.fn("composition.publish")(function* (
  item: Item,
  doc: LiveComposition,
  digest: string,
  content: Readonly<Record<string, string>>,
  file: string,
  plan: string,
) {
  const ws = yield* Workspace;
  yield* ws.safeDirectory(directory(item));
  const master = yield* ws.stat(file);

  const text = yield* Schema.encodeEffect(Snapshot)({ ...doc, master, digest, content, plan }).pipe(
    Effect.orDie,
  );

  yield* ws.writeText(`${directory(item)}/${digest}.json`, text);
  const previous = yield* readSnapshot(latest(item));

  const rollback = Option.match(previous, {
    onNone: () => ws.remove(latest(item)),
    onSome: (value) =>
      Schema.encodeEffect(Snapshot)(value).pipe(
        Effect.orDie,
        Effect.flatMap((data) => ws.writeText(latest(item), data)),
      ),
  });

  yield* ws.writeText(latest(item), text);
  yield* ws
    .publish(file, `${item.dir}/${doc.film.output}`)
    .pipe(Effect.onError(() => Effect.ignore(rollback)));
}, Effect.uninterruptible);

export const restoreComposition = Effect.fn("composition.restore")(function* (
  item: Item,
  media: string,
) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(latest(item)))) return;
  const last = yield* readSnapshot(latest(item));

  if (!Option.exists(last, (s) => s.film.output === media)) return;
  const file = `${item.dir}/${media}`;
  const digest = yield* ws.digest(file);
  const found = yield* readSnapshot(`${directory(item)}/${digest}.json`);

  if (Option.isNone(found) || found.value.film.output !== media) return;
  const snapshot = found.value;
  const master = yield* ws.stat(file);
  yield* ws.writeText(sourceFile(item), yield* encodeFilm(snapshot.film).pipe(Effect.orDie));
  yield* ws.writeText(
    latest(item),
    yield* Schema.encodeEffect(Snapshot)({ ...snapshot, master }).pipe(Effect.orDie),
  );
});

export const placeRevision = Effect.fn("composition.placeRevision")(function* (
  item: Item,
  revision: string,
  master?: string,
) {
  const ws = yield* Workspace;
  const saved = yield* openRevision(item, revision);
  const before = yield* currentRevision(item);
  const output = saved.film.output;

  if (master !== undefined) {
    const current = yield* assertOutput(item, saved.film);
    const file = `${item.dir}/${master}`;
    const digest = yield* ws.digest(file);
    const snapshot = yield* readSnapshot(`${directory(item)}/${digest}.json`);

    const conflict = new Conflict({ message: "The saved video no longer matches this edit." });

    if (
      Option.isNone(snapshot) ||
      snapshot.value.digest !== digest ||
      snapshot.value.film.output !== output
    )
      return yield* conflict;

    // Identical MP4s can share a digest after copied sources acquire new file identities.
    if (
      snapshot.value.revision !== revision &&
      !(yield* matchesRevision(item, saved, snapshot.value.revision))
    )
      return yield* conflict;

    if (!Option.exists(current, (s) => s.digest === digest)) {
      yield* ws.importFile(yield* ws.regularFile(file), `${item.dir}/${output}`);
      yield* restoreComposition(item, output);
    }
  }

  yield* writeReviewedFilm(item, before, saved, yield* encodeFilm(saved.film).pipe(Effect.orDie));

  return saved;
});
