import { Effect, Option, Schema } from "effect";

import { Composition, CompositionJson, Scene } from "../src/core/composition.ts";
import { revisionFile } from "../src/core/compositionRevision.ts";
import { CreativeRequest, Outline, Pitch } from "../src/core/creative.ts";
import { type WorkspaceError } from "../src/core/errors.ts";
import { type MediaVersion } from "../src/core/historySchema.ts";
import { type Item } from "../src/core/items.ts";
import { ProductionCopy } from "../src/core/planningProduction.ts";
import { Concept } from "../src/core/storyboard.ts";
import { Workspace } from "../src/core/workspace.ts";
import type { FilmString } from "./production-provenance-core.ts";

export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

export const wrapped = (cause: { readonly message: string }) =>
  new ToolError({ message: cause.message });

export const decodeFrozenCopy = Schema.decodeEffect(Schema.fromJsonString(ProductionCopy));

const SavedDraft = Schema.Struct({ film: Composition });

const decodeDraft = Schema.decodeEffect(Schema.fromJsonString(SavedDraft));

const decodeDirect = Schema.decodeEffect(CompositionJson);

export const samePlan = Schema.toEquivalence(Concept);

export const sameOutline = Schema.toEquivalence(Outline);

export const sameIdeas = Schema.toEquivalence(Schema.Array(Pitch));

export const sameIdea = Schema.toEquivalence(Pitch);

export const sameCreative = Schema.toEquivalence(CreativeRequest);

const sameScene = Schema.toEquivalence(Scene);

export interface FilmCopy {
  readonly version: MediaVersion;
  readonly path: string | undefined;
  readonly film: Composition | undefined;
}

export interface RevisionCopy {
  readonly path: string;
  readonly film: Composition | undefined;
}

const versionFilmPaths = Effect.fnUntraced(function* (item: Item, version: MediaVersion) {
  const ws = yield* Workspace;

  const primary = version.file.startsWith(`${item.dir}/`)
    ? version.file
    : `${item.dir}/${version.file}`;

  const candidates = [primary];

  if (version.revision !== undefined) {
    const fallback = `${item.dir}/${revisionFile(version.revision)}`;

    if (fallback !== primary) candidates.push(fallback);
  }

  const existing: Array<string> = [];

  for (const path of candidates)
    if (yield* ws.exists(path).pipe(Effect.mapError(wrapped))) existing.push(path);

  return existing;
});

const readFilmAt = Effect.fnUntraced(function* (path: string) {
  const ws = yield* Workspace;
  const text = yield* ws.readText(path).pipe(Effect.mapError(wrapped));
  const draft = yield* decodeDraft(text).pipe(Effect.option);

  if (Option.isSome(draft)) return draft.value.film;

  const direct = yield* decodeDirect(text).pipe(Effect.option);

  return Option.getOrUndefined(direct);
});

export const loadFilmCopy = Effect.fnUntraced(function* (item: Item, version: MediaVersion) {
  const paths = yield* versionFilmPaths(item, version);

  for (const path of paths) {
    const film = yield* readFilmAt(path);

    if (film !== undefined) return { version, path, film } satisfies FilmCopy;
  }

  return { version, path: paths[0], film: undefined } satisfies FilmCopy;
});

export const loadRevisionCopy = Effect.fnUntraced(function* (item: Item, revision: string) {
  const ws = yield* Workspace;
  const path = `${item.dir}/${revisionFile(revision)}`;

  if (!(yield* ws.exists(path).pipe(Effect.mapError(wrapped))))
    return { path, film: undefined } satisfies RevisionCopy;

  return { path, film: yield* readFilmAt(path) } satisfies RevisionCopy;
});

export interface FilmFieldDiff {
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

export const diffFilmFields = (
  before: Composition,
  after: Composition,
): ReadonlyArray<FilmFieldDiff> => {
  const diffs: Array<FilmFieldDiff> = [];

  const compare = (field: string, prior: string, next: string) => {
    if (prior !== next) diffs.push({ field, before: prior, after: next });
  };

  compare("music", JSON.stringify(before.music ?? null), JSON.stringify(after.music ?? null));
  compare("width", String(before.width), String(after.width));
  compare("height", String(before.height), String(after.height));
  compare("fps", `${before.fps.num}/${before.fps.den}`, `${after.fps.num}/${after.fps.den}`);
  compare("output", before.output, after.output);

  return diffs;
};

export const collectFiles = Effect.fnUntraced(function* (root: string) {
  const ws = yield* Workspace;

  const walk = (rel: string): Effect.Effect<ReadonlyArray<string>, WorkspaceError> =>
    Effect.gen(function* () {
      const entries = yield* ws.list(rel);

      const nested = yield* Effect.forEach(
        entries,
        (entry): Effect.Effect<ReadonlyArray<string>, WorkspaceError> =>
          entry.dir
            ? walk(`${rel}/${entry.name}`)
            : Effect.succeed([`${rel}/${entry.name}`] satisfies ReadonlyArray<string>),
        { concurrency: 4 },
      );

      return nested.flat();
    });

  return yield* walk(root);
});

export const filmStrings = (film: Composition): ReadonlyArray<FilmString> => {
  const strings: Array<FilmString> = [];

  const push = (sceneId: string | undefined, field: string, value: string, source: boolean) => {
    strings.push({ sceneId, field, value, source });
  };

  if (film.music !== undefined) push(undefined, "music.src", film.music.src, true);

  for (const scene of film.scenes) {
    push(scene.id, "scene.id", scene.id, false);

    if (scene.video !== undefined) push(scene.id, "video.src", scene.video.src, true);

    if (scene.audio !== undefined) push(scene.id, "audio.src", scene.audio.src, true);

    if (scene.clipAudio !== undefined) push(scene.id, "clipAudio.src", scene.clipAudio.src, true);

    for (const layer of scene.layers) {
      if (layer.kind === "text") push(scene.id, `layer[${layer.id}].text`, layer.text, false);
      else if (layer.kind === "image") push(scene.id, `layer[${layer.id}].src`, layer.src, true);
    }
  }

  return strings;
};

export interface SceneDiff {
  readonly id: string;
  readonly reasons: ReadonlyArray<string>;
}

export const diffScenes = (
  before: ReadonlyArray<Scene>,
  after: ReadonlyArray<Scene>,
): ReadonlyArray<SceneDiff> => {
  const beforeMap = new Map(before.map((scene, index) => [scene.id, { scene, index }]));
  const afterMap = new Map(after.map((scene, index) => [scene.id, { scene, index }]));
  const ids = [...new Set([...before.map((scene) => scene.id), ...after.map((scene) => scene.id)])];
  const diffs: Array<SceneDiff> = [];

  for (const id of ids) {
    const prior = beforeMap.get(id);
    const next = afterMap.get(id);

    if (prior === undefined) {
      diffs.push({ id, reasons: ["added"] });

      continue;
    }

    if (next === undefined) {
      diffs.push({ id, reasons: ["removed"] });

      continue;
    }

    const reasons: Array<string> = [];

    if (!sameScene(prior.scene, next.scene)) reasons.push("changed");

    if (prior.index !== next.index) reasons.push("moved");

    if (reasons.length > 0) diffs.push({ id, reasons });
  }

  return diffs;
};
