import { Effect, Schema } from "effect";

import { Composition, FrameRange } from "../src/core/composition.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { failure } from "./render-parity-error.ts";

const CACHE = `${STATE_DIR}/segments`;

const Seeded = Schema.Struct({
  id: Schema.NonEmptyString,
  dir: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
});

export type Seeded = typeof Seeded.Type;

export const Scenarios = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("large"), primary: Seeded }),
    Schema.Struct({
      kind: Schema.Literal("incremental"),
      primary: Seeded,
      edited: Composition,
      audioOnly: Composition,
      partial: FrameRange,
      variants: Schema.Tuple([Seeded, Seeded, Seeded]),
      clean: Seeded,
      cancel: Seeded,
      survivor: Seeded,
    }),
  ]),
);

export const scenariosFile = ".check/scenarios.json";

export const readScenarios = Effect.gen(function* () {
  const ws = yield* Workspace;

  return yield* ws.readText(scenariosFile).pipe(
    Effect.flatMap(Schema.decodeEffect(Scenarios)),
    Effect.mapError(() => failure("Cannot read the staged scenarios")),
  );
});

export const segments = Effect.gen(function* () {
  const ws = yield* Workspace;
  const entries = yield* ws.list(CACHE);
  const videos = entries.filter((entry) => !entry.dir && entry.name.endsWith(".mp4"));

  for (const { size } of videos) {
    if (size < 1 || size > 32 * 1024 * 1024)
      return yield* failure(`Out-of-bounds GPU segment: ${size} bytes`);
  }

  return new Set(videos.map((video) => `${CACHE}/${video.name}`));
});

export const corruptNewSegment = Effect.fn("milestone4.corruptNewSegment")(function* (
  before: ReadonlySet<string>,
) {
  const ws = yield* Workspace;
  const fresh = [...(yield* segments)].filter((file) => !before.has(file));
  const [file] = fresh;

  if (!file || fresh.length !== 1) return yield* failure("Expected one new GLB segment");

  // Leave the receipt and the file length untouched, but damage the cached payload.
  const bytes = yield* ws.peekBytes(yield* ws.regularFile(file), (yield* ws.stat(file)).size);
  const index = Math.floor(bytes.length / 2);
  const value = bytes[index];

  if (value === undefined) return yield* failure("Empty GLB segment");
  bytes[index] = value ^ 1;
  yield* ws.writeBytes(file, bytes);
});

export const clearCache = Effect.gen(function* () {
  const ws = yield* Workspace;
  yield* ws.safeDirectory(CACHE);
  yield* ws.remove(CACHE);

  if (yield* ws.exists(CACHE)) return yield* failure("Could not clear the isolated segment cache");
});

// Leave the whole-film AAC warm so the failed attempt can't race a new mix against window loss.
export const evictPictures = Effect.gen(function* () {
  const ws = yield* Workspace;
  const files = yield* segments;

  if (files.size !== 10) return yield* failure("Expected ten pictures before renderer recovery");

  for (const file of files) {
    yield* ws.remove(file);
    yield* ws.remove(`${file}.sha256`);
  }
});
