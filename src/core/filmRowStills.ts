import { Effect, Option } from "effect";

import { type Composition, type LiveComposition, layerSources, secondsAt } from "./composition.ts";
import { encodePictures, engineVersion, frameParts } from "./compositionCache.ts";
import type { Part } from "./compositionEncode.ts";
import { inspect } from "./compositionExport.ts";
import {
  assetFile,
  directory,
  publishSource,
  type StagedSource,
  withTemporaryPins,
} from "./compositionRevision.ts";
import { assertOutput } from "./compositionStore.ts";
import { newUuid } from "./crypto.ts";
import { CommandFailed, Conflict } from "./errors.ts";
import type { Item } from "./items.ts";
import { ffmpeg } from "./media.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

const LONG_EDGE = 540;

export interface StillTarget {
  readonly frame: number;
}

export interface SceneStill {
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** Fit a frame inside a 540 px square without enlarging a smaller film. */
const stillSize = (width: number, height: number) => {
  const long = Math.max(width, height);

  if (long <= LONG_EDGE) return { width, height };
  const scale = LONG_EDGE / long;

  return { width: even(width * scale), height: even(height * scale) };
};

const stillArgs = (
  source: string,
  output: string,
  time: number | undefined,
  width: number,
  height: number,
) => [
  ...(time === undefined ? [] : ["-ss", String(time)]),
  "-i",
  source,
  "-frames:v",
  "1",
  "-an",
  "-vf",
  `scale=${width}:${height}`,
  "-q:v",
  "3",
  output,
];

const pictureStillArgs = (source: string, output: string, width: number, height: number) => [
  "-i",
  source,
  "-frames:v",
  "1",
  "-an",
  // A decoded PNG frame is full-range gbr; the JPEG encoder picks its RGB matrix from that.
  "-vf",
  `format=rgb24,setparams=colorspace=gbr:range=pc,scale=${width}:${height}`,
  "-q:v",
  "3",
  output,
];

const pictureSources = (parts: ReadonlyArray<Part>) => {
  const paths = new Set<string>();

  for (const { shot } of parts) {
    const { scene } = shot;

    if (scene.video !== undefined) paths.add(scene.video.src);

    for (const layer of scene.layers) for (const src of layerSources(layer)) paths.add(src);
  }

  return [...paths];
};

const preparePictures = Effect.fnUntraced(function* (
  item: Item,
  film: Composition,
  live: LiveComposition,
  frames: ReadonlyArray<number>,
) {
  const ws = yield* Workspace;
  const parts = yield* frameParts(film, frames);
  const scratch = `${STATE_DIR}/segments/.${yield* newUuid}`;

  yield* Effect.acquireRelease(ws.safeDirectory(scratch), () => Effect.ignore(ws.remove(scratch)));
  const scenes = parts.map((part) => part.shot.scene);

  const assets = yield* withTemporaryPins(
    inspect(item, { ...film, scenes }, live.assets, pictureSources(parts)),
  );

  const engine = yield* engineVersion;

  return yield* encodePictures(film, parts, assets, scratch, "selection", engine);
});

const publishStills = Effect.fnUntraced(function* (item: Item, staged: readonly StagedSource[]) {
  const ws = yield* Workspace;
  yield* ws.safeDirectory(`${directory(item)}/assets`);
  yield* Effect.forEach(staged, publishSource, { discard: true });
});

/** Render private files now. Only a validated row publishes them; the scope removes the rest. */
export const stageSceneStills = Effect.fn("filmRow.stageStills")(function* (
  item: Item,
  live: LiveComposition,
  targets: ReadonlyArray<StillTarget>,
) {
  const ws = yield* Workspace;
  const { film } = live;
  const size = stillSize(film.width, film.height);
  const dir = `${STATE_DIR}/film-row/${yield* newUuid}`;
  const outputRel = `${item.dir}/${film.output}`;
  const fast = live.published && (live.sinceExport?.length ?? 0) === 0;

  const confirmed = fast
    ? yield* assertOutput(item, film).pipe(Effect.catchTag("Conflict", () => Effect.succeedNone))
    : Option.none();

  const videoAbs = Option.isSome(confirmed)
    ? Option.getOrUndefined(yield* Effect.option(ws.regularFile(outputRel)))
    : undefined;

  const pinnedDigest =
    videoAbs === undefined
      ? undefined
      : Option.getOrUndefined(Option.map(confirmed, (output) => output.digest));

  yield* Effect.acquireRelease(ws.safeDirectory(dir), () => Effect.ignore(ws.remove(dir)));

  const indexed = targets.map((target, index) => ({ target, index }));
  const frames = targets.map((target) => target.frame);

  const rendered = yield* Effect.scoped(
    Effect.gen(function* () {
      const pictures =
        videoAbs === undefined ? yield* preparePictures(item, film, live, frames) : undefined;

      return yield* Effect.forEach(
        indexed,
        Effect.fnUntraced(function* ({ target, index }) {
          const fileRel = `${dir}/${index}.jpg`;
          const outputAbs = yield* ws.abs(fileRel);

          if (videoAbs !== undefined) {
            yield* ffmpeg(
              stillArgs(
                videoAbs,
                outputAbs,
                secondsAt(film.fps, target.frame),
                size.width,
                size.height,
              ),
            );
          } else {
            const sourceRel = pictures?.[index];

            if (sourceRel === undefined)
              return yield* new CommandFailed({
                message: `Could not render frame ${target.frame}`,
              });
            yield* ffmpeg(
              pictureStillArgs(
                yield* ws.regularFile(sourceRel),
                outputAbs,
                size.width,
                size.height,
              ),
            );
          }

          const digest = yield* ws.digest(fileRel);
          const src = assetFile(digest, fileRel);

          return {
            still: { src, ...size } satisfies SceneStill,
            source: { digest, pin: `${item.dir}/${src}`, staged: Option.some(fileRel) },
          };
        }),
        { concurrency: 4 },
      );
    }),
  );

  if (pinnedDigest !== undefined) {
    const current = yield* ws.digest(outputRel).pipe(Effect.option);

    if (!Option.contains(current, pinnedDigest))
      return yield* new Conflict({ message: "The video changed. Make the row again." });
  }

  return {
    stills: rendered.map(({ still }) => still),
    publish: publishStills(
      item,
      rendered.map(({ source }) => source),
    ),
  };
});

export const sceneStills = Effect.fn("filmRow.stills")(function* (
  item: Item,
  live: LiveComposition,
  targets: ReadonlyArray<StillTarget>,
) {
  const staged = yield* stageSceneStills(item, live, targets);
  yield* staged.publish;

  return staged.stills;
}, Effect.scoped);
