import { Cache, Context, Effect, Exit, Layer, Option, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { filterThreads } from "./compositionEncode.ts";
import { loadFilm } from "./compositionRevision.ts";
import { CommandFailed, Conflict, NotFound } from "./errors.ts";
import type { Item } from "./items.ts";
import { inputOptions } from "./media.ts";
import { commandOptions, spawnFailure } from "./process.ts";
import { mediaStamp, SCRUB_GRID, SCRUB_OVERVIEW, type ScrubRequest } from "./videoPreviewSchema.ts";
import { Workspace } from "./workspace.ts";

const maxBytes = 2 * 1024 * 1024;

const extract = Effect.fn("scrub.extract")(
  function* (key: ScrubRequest) {
    const ws = yield* Workspace;
    const input = yield* ws.regularFile(key.src);
    const { columns, rows, seconds, edge } = key.overview === true ? SCRUB_OVERVIEW : SCRUB_GRID;
    const cells = columns * rows;

    const filters = [
      `fps=${cells / seconds}:start_time=0:round=up`,
      `scale=${edge}:${edge}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear`,
      `tpad=stop_mode=clone:stop=${cells}`,
      `tile=${columns}x${rows}`,
    ].join(",");

    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const command = ChildProcess.make(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-filter_threads",
        "1",
        "-ss",
        String(key.page * seconds),
        "-t",
        String(seconds + 0.1),
        ...inputOptions(filterThreads),
        "-i",
        input,
        "-map",
        "0:v:0",
        "-an",
        "-vf",
        filters,
        "-frames:v",
        "1",
        "-q:v",
        "4",
        "-threads",
        "1",
        "-fs",
        String(maxBytes),
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      commandOptions({}),
    );

    const child = yield* spawner.spawn(command);

    const [image, , status] = yield* Effect.all(
      [child.stdout.pipe(Stream.mkUint8Array), child.stderr.pipe(Stream.runDrain), child.exitCode],
      { concurrency: 3 },
    );

    if (Number(status) !== 0 || image.length === 0 || image.length > maxBytes)
      return yield* new NotFound({ message: "Scrub frames unavailable." });

    return image;
  },
  Effect.scoped,
  Effect.catchTag("PlatformError", (error) => Effect.fail(spawnFailure("ffmpeg")(error))),
  Effect.timeoutOrElse({
    duration: "4 seconds",
    orElse: () => Effect.fail(new CommandFailed({ message: "Scrub preview timed out." })),
  }),
);

const makeScrubPreview = Effect.gen(function* () {
  const gate = yield* Semaphore.make(2);

  const cache = yield* Cache.makeWith((key: ScrubRequest) => gate.withPermits(1)(extract(key)), {
    capacity: 12,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? "1 minute" : 0),
  });

  return Effect.fn("scrub.preview")(function* (item: Item, request: ScrubRequest) {
    const ws = yield* Workspace;
    const { src, stamp } = request;

    const media = item.media.find((m) => m.kind === "video" && m.name === src);

    if (media === undefined) {
      const film = yield* Effect.option(loadFilm(item));

      if (!Option.exists(film, (f) => f.scenes.some((s) => s.video?.src === src)))
        return yield* new NotFound({ message: "Select footage in this item." });
    }

    const path = `${item.dir}/${src}`;
    const stale = new Conflict({ message: "The footage changed." });

    const identity = yield* ws.fastIdentity(path);

    if (
      Option.isNone(identity) ||
      (identity.value !== stamp && (media === undefined || mediaStamp(media) !== stamp))
    )
      return yield* stale;
    const bytes = yield* Cache.get(cache, { ...request, src: path, stamp: identity.value });

    if (!Option.contains(yield* ws.fastIdentity(path), identity.value)) return yield* stale;

    return bytes;
  });
});

export class ScrubPreview extends Context.Service<
  ScrubPreview,
  Effect.Success<typeof makeScrubPreview>
>()("cutfac/ScrubPreview") {
  static readonly layer = Layer.effect(ScrubPreview, makeScrubPreview);
}
