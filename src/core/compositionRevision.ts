import { Effect, Option, Schema } from "effect";

import {
  Composition,
  CompositionJson,
  COMPOSITION_FILE,
  MAX_COMPOSITION_BYTES,
  sources,
  type LiveComposition,
} from "./composition.ts";
import { sha256 } from "./crypto.ts";
import { Conflict, InvalidRequest, NotFound } from "./errors.ts";
import { byteLength, fileKey } from "./fileName.ts";
import type { Item } from "./items.ts";
import { extension } from "./media.ts";
import { Workspace } from "./workspace.ts";

export type FilmFolder = Pick<Item, "dir">;

export const directory = (item: FilmFolder) => `${item.dir}/history/compositions`;

export const revisionFile = (key: string) => `history/compositions/revisions/${fileKey(key)}.json`;

export const assetFile = (digest: string, src: string) =>
  `history/compositions/assets/${digest}.${extension(src)}`;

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

export const prepareRevision = Effect.fn("composition.prepareRevision")(function* (
  item: FilmFolder,
  film: Composition,
) {
  const ws = yield* Workspace;
  const text = yield* encodeFilm(film);

  const entries = yield* Effect.forEach(
    sources(film),
    (src) =>
      Effect.gen(function* () {
        const file = `${item.dir}/${src}`;

        return [src, (yield* ws.exists(file)) ? yield* ws.identity(file) : "missing"] as const;
      }),
    { concurrency: 8 },
  );

  const assets = Object.fromEntries(entries);

  return { text, doc: { film, assets, revision: yield* revisionOf(film, assets, text) } };
});

export const describeFilm = (item: FilmFolder, film: Composition) =>
  prepareRevision(item, film).pipe(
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

const sourcePin = Effect.fnUntraced(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
) {
  const ws = yield* Workspace;
  const file = `${item.dir}/${src}`;

  if (stamp === "missing")
    return yield* new InvalidRequest({
      message: `Missing ${src}. Reconnect it or change the source in the film.`,
    });
  const digest = yield* ws.digest(file);
  const pin = `${item.dir}/${assetFile(digest, src)}`;
  const conflict = new Conflict({ message: `${src} changed. Read the film and try again.` });

  if ((yield* ws.identity(file)) !== stamp) return yield* conflict;

  return { file, pin, digest, conflict };
});

/** Check a source and return where its pinned copy belongs and its digest, without copying it. */
export const checkSource = Effect.fn("composition.checkSource")(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
) {
  const ws = yield* Workspace;
  const { pin, digest } = yield* sourcePin(item, src, stamp);

  return { path: yield* ws.abs(pin), digest };
});

export const pinSource = Effect.fn("composition.pinSource")(function* (
  item: FilmFolder,
  src: string,
  stamp: string | undefined,
) {
  const ws = yield* Workspace;
  const { file, pin, digest, conflict } = yield* sourcePin(item, src, stamp);

  if (file !== pin) {
    yield* ws.exclusive(
      "source:" + digest.slice(0, 2),
      Effect.gen(function* () {
        if (!(yield* ws.exists(pin)) || (yield* ws.digest(pin)) !== digest) {
          yield* ws.safeDirectory(`${directory(item)}/assets`);
          yield* ws.importFile(yield* ws.regularFile(file), pin);

          if ((yield* ws.digest(pin)) !== digest || (yield* ws.identity(file)) !== stamp)
            return yield* conflict;
        }
      }),
    );
  }

  return { path: yield* ws.regularFile(pin), digest };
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

    if ((yield* ws.digest(`${item.dir}/${saved}`)) !== digest)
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
      layers: scene.layers.map((layer) => (layer.kind === "image" ? relink(layer) : layer)),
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
