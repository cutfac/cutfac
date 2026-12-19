import { Effect, Option } from "effect";

import { type LiveComposition, secondsAt } from "./composition.ts";
import { renderRange } from "./compositionExport.ts";
import { assetFile, pinSource } from "./compositionRevision.ts";
import { assertOutput } from "./compositionStore.ts";
import { newUuid } from "./crypto.ts";
import { frameArgs } from "./editContext.ts";
import { Conflict } from "./errors.ts";
import type { Item } from "./items.ts";
import { ffmpeg, probe } from "./media.ts";
import { Workspace } from "./workspace.ts";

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

const renderStill = Effect.fnUntraced(function* (
  item: Item,
  live: LiveComposition,
  frame: number,
  outputAbs: string,
  pictureRel: string,
  size: { readonly width: number; readonly height: number },
) {
  const ws = yield* Workspace;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const made = yield* renderRange(
        item,
        live,
        { from: frame, until: frame + 1 },
        frame,
        () => Effect.void,
      );

      const pictureAbs = yield* ws.abs(`${item.dir}/${pictureRel}`);

      yield* ffmpeg(frameArgs(yield* ws.regularFile(made.file), pictureAbs));
      yield* ffmpeg(stillArgs(pictureAbs, outputAbs, undefined, size.width, size.height));
    }),
  );
});

/** Pull one still per target scene from the film, pin it under the composition assets and clean up. */
export const sceneStills = Effect.fn("filmRow.stills")(function* (
  item: Item,
  live: LiveComposition,
  targets: ReadonlyArray<StillTarget>,
) {
  const ws = yield* Workspace;
  const { film } = live;
  const size = stillSize(film.width, film.height);
  const folder = `review/film-row/${yield* newUuid}`;
  const dir = `${item.dir}/${folder}`;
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

  yield* ws.safeDirectory(dir);

  const indexed = targets.map((target, index) => ({ target, index }));

  const stills = yield* Effect.forEach(
    indexed,
    Effect.fnUntraced(function* ({ target, index }) {
      const rel = `${folder}/${index}.jpg`;
      const fileRel = `${item.dir}/${rel}`;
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
        yield* renderStill(item, live, target.frame, outputAbs, `${folder}/${index}.png`, size);
      }

      const info = yield* probe(outputAbs);
      const stamp = yield* ws.identity(fileRel);
      const pinned = yield* pinSource(item, rel, stamp);

      return {
        src: assetFile(pinned.digest, rel),
        width: info.width,
        height: info.height,
      } satisfies SceneStill;
    }),
    { concurrency: 2 },
  ).pipe(Effect.ensuring(Effect.ignore(ws.remove(dir))));

  if (pinnedDigest !== undefined) {
    const current = yield* ws.digest(outputRel).pipe(Effect.option);

    if (!Option.contains(current, pinnedDigest))
      return yield* new Conflict({ message: "The video changed. Make the row again." });
  }

  return stills;
});
