import { Context, Effect, Exit, Option, Ref, Schema, Scope } from "effect";

import {
  Composition,
  CompositionJson,
  COMPOSITION_FILE,
  MAX_COMPOSITION_BYTES,
  sources,
  type LiveComposition,
} from "./composition.ts";
import { isSelfContainedModel, MAX_MODEL_BYTES } from "./compositionModel.ts";
import { newUuid, sha256 } from "./crypto.ts";
import { Conflict, InvalidRequest, NotFound, type WorkspaceError } from "./errors.ts";
import { byteLength, fileKey } from "./fileName.ts";
import type { Item } from "./items.ts";
import { extension } from "./media.ts";
import { Workspace } from "./workspace.ts";

export type FilmFolder = Pick<Item, "dir">;

export const directory = (item: FilmFolder) => `${item.dir}/history/compositions`;

export const revisionFile = (key: string) => `history/compositions/revisions/${fileKey(key)}.json`;

export const assetFile = (digest: string, src: string) =>
  `history/compositions/assets/${digest}.${extension(src)}`;

export const isModelSource = (src: string) => /\.(glb|gltf)$/iu.test(src);

export class InvalidModel extends InvalidRequest.extend<InvalidModel>("InvalidModel")({
  src: Schema.String,
}) {}

const modelMessage = (src: string) =>
  `Use a self-contained GLB or glTF model up to 128 MiB for ${src}. Embed all buffers and use only static embedded PNG, JPEG, or WebP textures. Limit each texture to 8192 pixels per side and all textures combined to 32 Mi pixels per model.`;

const missingSource = (src: string) =>
  new InvalidRequest({ message: `Missing ${src}. Reconnect it or change the source in the film.` });

const oversized = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;
  yield* ws.regularFile(file);

  return (yield* ws.stat(file)).size > MAX_MODEL_BYTES;
});

const validateModel = Effect.fnUntraced(function* (src: string, file: string) {
  if (!isModelSource(src)) return;
  const ws = yield* Workspace;
  const bytes = yield* ws.peekBytes(yield* ws.regularFile(file), MAX_MODEL_BYTES + 1);

  if (!isSelfContainedModel(bytes))
    return yield* new InvalidModel({ src, message: modelMessage(src) });
});

const Draft = Schema.fromJsonString(
  Schema.Struct({
    film: Composition,
    assets: Schema.Record(Schema.String, Schema.String),
    content: Schema.Record(Schema.String, Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  }),
);

export const sourceFile = (item: FilmFolder) => `${item.dir}/${COMPOSITION_FILE}`;

export const encodeFilm = Schema.encodeEffect(CompositionJson);

const readFilm = Schema.decodeEffect(CompositionJson, { onExcessProperty: "error" });

export const filmFrom = Effect.fn("composition.loadFilm")(function* (file: string) {
  const ws = yield* Workspace;
  const full = yield* ws.regularFile(file);
  const text = yield* ws.peekText(full, MAX_COMPOSITION_BYTES + 4);

  if (byteLength(text) > MAX_COMPOSITION_BYTES)
    return yield* new InvalidRequest({ message: "composition.json exceeds 512 KiB" });

  return yield* readFilm(text).pipe(
    Effect.mapError((e) => new InvalidRequest({ message: `${COMPOSITION_FILE}: ${e.message}` })),
  );
});

export const loadFilm = (item: FilmFolder) => filmFrom(sourceFile(item));

export type Revision = Pick<LiveComposition, "film" | "revision" | "assets">;

function revisionOf(film: Composition, assets: Revision["assets"], text: string) {
  return sha256(
    text +
      sources(film)
        .map((src) => `${src}:${assets[src]}`)
        .join("\n"),
  );
}

const describe = Effect.fn("composition.describeRevision")(function* (
  item: FilmFolder,
  film: Composition,
  mode: "read" | "save",
) {
  const ws = yield* Workspace;
  const text = yield* encodeFilm(film);
  const paths = sources(film);

  const entries = yield* Effect.forEach(
    paths,
    (src) =>
      Effect.gen(function* () {
        const file = `${item.dir}/${src}`;

        const model = isModelSource(src);

        if (!(yield* ws.exists(file))) {
          if (model && mode === "save") return yield* missingSource(src);

          return [src, "missing"] as const;
        }

        if (model && (yield* oversized(file))) {
          if (mode === "save") return yield* new InvalidRequest({ message: modelMessage(src) });

          return [src, "missing"] as const;
        }

        const stamp = yield* ws.identity(file);

        if (model && mode === "save") yield* validateModel(src, file);

        return [src, stamp] as const;
      }),
    { concurrency: mode === "save" && paths.some(isModelSource) ? 2 : 8 },
  );

  const assets = Object.fromEntries(entries);

  return { text, doc: { film, assets, revision: yield* revisionOf(film, assets, text) } };
});

// A save can write the first draft before history capture. Reads must still allow source repair.
export const prepareRevision = (item: FilmFolder, film: Composition) =>
  describe(item, film, "save");

export const describeFilm = (item: FilmFolder, film: Composition) =>
  describe(item, film, "read").pipe(
    Effect.catchTag("SchemaError", Effect.die),
    Effect.map(({ doc }) => doc),
  );

export const currentRevision = Effect.fn("composition.currentRevision")(function* (
  item: FilmFolder,
) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(sourceFile(item)))) return Option.none<Revision>();

  return Option.some(yield* describeFilm(item, yield* loadFilm(item)));
});

export interface SourceCheck {
  /** The digest the source must still have, such as the one it had when it was probed. */
  readonly expected?: string;
  /** The error for a source that is gone, instead of the WorkspaceError. */
  readonly missing?: InvalidRequest;
}

const holds = Effect.fnUntraced(function* (file: string, digest: string) {
  const ws = yield* Workspace;

  if (isModelSource(file) && (yield* oversized(file).pipe(Effect.orElseSucceed(() => true))))
    return false;

  return Option.contains(yield* Effect.option(ws.digest(file)), digest);
});

const sourcePin = Effect.fnUntraced(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
  check: SourceCheck = {},
) {
  const ws = yield* Workspace;
  const file = `${item.dir}/${src}`;

  const conflict = new Conflict({ message: `${src} changed. Read the film and try again.` });

  const read = <A, R>(effect: Effect.Effect<A, WorkspaceError, R>) =>
    effect.pipe(
      Effect.catchTag("WorkspaceError", (error) =>
        Effect.gen(function* () {
          if (!(yield* ws.exists(file))) return yield* check.missing ?? error;
          const now = yield* Effect.option(ws.identity(file));

          return yield* Option.exists(now, (identity) => identity !== stamp) ? conflict : error;
        }),
      ),
    );

  if (
    isModelSource(src) &&
    (stamp !== "missing" || (yield* ws.exists(file))) &&
    (yield* read(oversized(file)))
  )
    return yield* new InvalidRequest({ message: modelMessage(src) });

  if (stamp === "missing") return yield* missingSource(src);
  const digest = yield* read(ws.digest(file));
  const pin = `${item.dir}/${assetFile(digest, src)}`;

  if (
    (check.expected !== undefined && digest !== check.expected) ||
    (yield* read(ws.identity(file))) !== stamp
  )
    return yield* conflict;

  return { file, pin, digest, conflict, read };
});

/** Run pinSource's checks on a source and return its digest, without copying it. */
export const checkSource = Effect.fn("composition.checkSource")(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
) {
  const { digest } = yield* sourcePin(item, src, stamp);

  return { digest };
});

/** A source copied under a private name next to its pin, until publishSource renames it there. */
export interface StagedSource {
  readonly digest: string;
  readonly pin: string;
  readonly staged: Option.Option<string>;
}

/**
 * Copy a source for pinning and check the copy holds the digest the source had at `stamp`. Nothing
 * is staged when the pin already holds it. Remove an unpublished copy with discardSource.
 */
export const stageSource = Effect.fn("composition.stageSource")(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
  check: SourceCheck = {},
) {
  const ws = yield* Workspace;
  const { file, pin, digest, conflict, read } = yield* sourcePin(item, src, stamp, check);

  if (file === pin || (yield* holds(pin, digest))) {
    yield* validateModel(src, pin);

    return { digest, pin, staged: Option.none() } satisfies StagedSource;
  }

  yield* ws.safeDirectory(`${directory(item)}/assets`);
  const staged = `${directory(item)}/assets/.staged-${yield* newUuid}.${extension(src)}`;

  yield* Effect.gen(function* () {
    yield* read(ws.importFile(yield* read(ws.regularFile(file)), staged));

    if (isModelSource(src) && (yield* oversized(staged))) return yield* conflict;

    if ((yield* ws.digest(staged)) !== digest || (yield* read(ws.identity(file))) !== stamp)
      return yield* conflict;

    yield* validateModel(src, staged);
  }).pipe(Effect.onError(() => Effect.ignore(ws.remove(staged))));

  return { digest, pin, staged: Option.some(staged) } satisfies StagedSource;
});

/**
 * Move a staged copy onto its pin, unless the pin already holds the same bytes: replacing a correct
 * pin would change the file under anyone reading it.
 */
export const publishSource = Effect.fnUntraced(function* (source: StagedSource) {
  if (Option.isNone(source.staged)) return;
  const ws = yield* Workspace;
  const staged = source.staged.value;

  yield* ws.exclusive(
    "pin:" + source.digest.slice(0, 2),
    Effect.gen(function* () {
      if (yield* holds(source.pin, source.digest)) return yield* Effect.ignore(ws.remove(staged));

      yield* ws.publish(staged, source.pin);
    }),
  );
});

export const discardSource = Effect.fnUntraced(function* (source: StagedSource) {
  if (Option.isNone(source.staged)) return;
  const ws = yield* Workspace;

  yield* Effect.ignore(ws.remove(source.staged.value));
});

interface PinLease {
  readonly scope: Scope.Scope;
  readonly retain: Effect.Effect<void, never, Scope.Scope>;
}

const TemporaryPins = Context.Reference<Option.Option<PinLease>>("cutfac/TemporaryPins", {
  defaultValue: Option.none,
});

/** A speculative render and the shared encoders it starts can finish in either order. */
export const withTemporaryPins = Effect.fnUntraced(function* <A, E, R>(
  render: Effect.Effect<A, E, R>,
) {
  const scope = yield* Scope.make();
  const users = yield* Ref.make(0);

  const retain = Effect.acquireRelease(
    Ref.update(users, (n) => n + 1),
    () =>
      Effect.flatMap(
        Ref.updateAndGet(users, (n) => n - 1),
        (n) => (n === 0 ? Scope.close(scope, Exit.void) : Effect.void),
      ),
  );

  yield* retain;

  return yield* Effect.provideService(render, TemporaryPins, Option.some({ scope, retain }));
});

export const retainTemporaryPins = Effect.fnUntraced(function* (scope: Scope.Scope) {
  const pins = yield* TemporaryPins;

  if (Option.isSome(pins)) yield* Scope.provide(pins.value.retain, scope);
});

export const pinSource = Effect.fn("composition.pinSource")(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
) {
  const ws = yield* Workspace;
  const temporary = yield* TemporaryPins;

  if (Option.isSome(temporary)) {
    const source = yield* Effect.acquireRelease(stageSource(item, src, stamp), discardSource).pipe(
      Scope.provide(temporary.value.scope),
    );

    const path = Option.getOrElse(source.staged, () => source.pin);

    return { path: yield* ws.regularFile(path), digest: source.digest };
  }

  return yield* Effect.acquireUseRelease(
    stageSource(item, src, stamp),
    Effect.fnUntraced(function* (source) {
      yield* publishSource(source);

      return { path: yield* ws.regularFile(source.pin), digest: source.digest };
    }),
    discardSource,
  );
});

export const rememberRevision = Effect.fn("composition.rememberRevision")(function* (
  item: FilmFolder,
  doc: Revision,
) {
  const ws = yield* Workspace;
  const file = revisionFile(doc.revision);
  const dest = `${item.dir}/${file}`;

  if (!(yield* ws.exists(dest))) {
    const records = yield* Effect.forEach(
      sources(doc.film),
      (src) =>
        Effect.map(pinSource(item, src, doc.assets[src]), (asset) => [src, asset.digest] as const),
      { concurrency: 3 },
    );

    const text = yield* Schema.encodeEffect(Draft)({
      film: doc.film,
      assets: doc.assets,
      content: Object.fromEntries(records),
    }).pipe(Effect.orDie);

    yield* ws.safeDirectory(`${directory(item)}/revisions`);
    yield* ws.writeText(dest, text);
  }

  return file;
});

export const openRevision = Effect.fn("composition.openRevision")(function* (
  item: FilmFolder,
  revision: string,
) {
  const ws = yield* Workspace;
  const path = `${item.dir}/${revisionFile(revision)}`;

  if (!(yield* ws.exists(path)))
    return yield* new NotFound({ message: "This edit is no longer available." });
  const raw = yield* ws.peekText(yield* ws.regularFile(path), MAX_COMPOSITION_BYTES * 2);

  const { film, assets, content } = yield* Schema.decodeEffect(Draft)(raw).pipe(
    Effect.mapError(() => new InvalidRequest({ message: "Cannot read the saved edit." })),
  );

  const text = yield* encodeFilm(film).pipe(Effect.orDie);

  if ((yield* revisionOf(film, assets, text)) !== revision)
    return yield* new Conflict({ message: "This saved edit has changed." });
  const current = yield* describeFilm(item, film);

  if (current.revision === revision) return current;

  const replacements = new Map<string, string>();

  for (const src of sources(film)) {
    const digest = content[src];

    if (current.assets[src] === assets[src] || digest === undefined) continue;

    if (current.assets[src] !== "missing" && (yield* ws.digest(`${item.dir}/${src}`)) === digest)
      continue;
    const saved = assetFile(digest, src);

    if (!(yield* holds(`${item.dir}/${saved}`, digest)))
      return yield* new Conflict({ message: `Cannot recover the original ${src}.` });
    replacements.set(src, saved);
  }

  const relink = <T extends { readonly src: string }>(source: T) => ({
    ...source,
    src: replacements.get(source.src) ?? source.src,
  });

  const restored: Composition = {
    ...film,
    ...(film.music && { music: relink(film.music) }),
    scenes: film.scenes.map((scene) => ({
      ...scene,
      ...(scene.video && { video: relink(scene.video) }),
      ...(scene.audio && { audio: relink(scene.audio) }),
      ...(scene.clipAudio && { clipAudio: relink(scene.clipAudio) }),
      layers: scene.layers.map((layer) => {
        if (layer.kind === "image") return relink(layer);

        if (layer.kind !== "scene3d") return layer;

        return {
          ...layer,
          objects: layer.objects.map((object) => (object.kind === "glb" ? relink(object) : object)),
        };
      }),
    })),
  };

  return yield* describeFilm(item, restored);
});

export const matchesRevision = Effect.fn("composition.matchesRevision")(function* (
  item: FilmFolder,
  current: Revision,
  revision: string,
) {
  if (current.revision === revision) return true;
  const saved = yield* openRevision(item, revision).pipe(Effect.option);

  return Option.exists(saved, (doc) => doc.revision === current.revision);
});
