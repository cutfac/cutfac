import { Clock, Effect, Option, Result, Schema } from "effect";

import { applyClipCommand, type ClipCommand } from "./clipCommands.ts";
import {
  Composition,
  FrameRange,
  MAX_COMPOSITION_BYTES,
  changedRanges,
  type LiveComposition,
} from "./composition.ts";
import { commitRevision, type RevisionEdit } from "./compositionHistory.ts";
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

import { Conflict, InvalidRequest } from "./errors.ts";
import { byteLength, fileKey } from "./fileName.ts";
import { getItem, type Item } from "./items.ts";
import { processAlive } from "./process.ts";
import { Workspace, type FileStat } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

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

const acquire = Effect.fnUntraced(function* (item: Pick<Item, "id">) {
  const ws = yield* Workspace;
  const folder = `${STATE_DIR}/compositions`;
  const lock = `${folder}/${fileKey(item.id)}.lock`;
  yield* ws.safeDirectory(folder);
  const claim = ws.claimFile(lock, String(process.pid));

  if (yield* claim) return lock;

  const conflict = new Conflict({
    message: "This edit is being saved. Read the latest composition and try again.",
  });

  const data = yield* ws.peekText(yield* ws.regularFile(lock), 32);

  const owner = Schema.decodeOption(
    Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
  )(data);

  const age = (yield* Clock.currentTimeMillis) - (yield* ws.stat(lock)).mtime;

  if (Option.isSome(owner) ? yield* processAlive(owner.value) : age < 30000) return yield* conflict;
  yield* ws.remove(lock);

  if (!(yield* claim)) return yield* conflict;

  return lock;
});

// The board and an agent's MCP server can publish from different processes.
export function withFilmLock<A, E, R>(item: Pick<Item, "id">, work: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const ws = yield* Workspace;

    return yield* ws.exclusive(
      "composition:" + item.id,
      Effect.acquireUseRelease(
        acquire(item),
        () => work,
        (file) => Effect.ignore(ws.remove(file)),
      ),
    );
  });
}

const writeFilm = Effect.fn("composition.saveFilm")(function* (
  item: Item,
  input: Composition | ScenePatch | ClipCommand,
  expected: string | undefined,
  edit?: RevisionEdit,
) {
  const ws = yield* Workspace;
  const current = yield* currentRevision(item);

  if (Option.getOrUndefined(Option.map(current, (doc) => doc.revision)) !== expected)
    return yield* new Conflict({
      message: "The composition changed. Read it again before saving.",
    });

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
    feedbackId: "version" in input ? undefined : input.feedbackId,
  });

  return result;
});

export const saveCommand = Effect.fn("composition.saveCommand")(function* (
  id: string,
  command: ClipCommand,
  revision: string,
  via: "board" | "agent",
  source?: string,
) {
  return yield* withFilmLock(
    { id },
    Effect.gen(function* () {
      const item = yield* getItem(id);

      if (source !== undefined) {
        const base = yield* editableSource(item, source);

        if (base.revision !== revision)
          return yield* new Conflict({ message: "The source video changed. Open it again." });

        return yield* writeFilm(item, command, undefined, { cause: "edit", base });
      }

      return yield* writeFilm(
        item,
        command,
        revision,
        via === "board" ? { cause: "edit" } : undefined,
      );
    }),
  );
});

export const saveFilm = (
  item: Item,
  film: Composition,
  expected: string | undefined,
  edit?: RevisionEdit,
) => withFilmLock(item, Effect.asVoid(writeFilm(item, film, expected, edit)));

export const savePatch = (id: string, patch: ScenePatch, expected: string) =>
  withFilmLock(
    { id },
    Effect.flatMap(getItem(id), (item) => writeFilm(item, patch, expected)),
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
