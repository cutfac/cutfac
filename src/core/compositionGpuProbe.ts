import { Effect, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { GPU_SEGMENT_BYTES } from "../gpuProtocol.ts";
import { CommandFailed } from "./errors.ts";
import { commandOptions, spawnFailure, STOP_GRACE } from "./process.ts";

const invalid = (reason: string) => new CommandFailed({ message: `Export mismatch: ${reason}` });

const probe = Effect.fn("composition.gpuProbe")(
  function* <A>(
    args: readonly string[],
    read: (
      bytes: Stream.Stream<Uint8Array, PlatformError>,
    ) => Effect.Effect<A, PlatformError | CommandFailed>,
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const child = yield* spawner.spawn(
      ChildProcess.make(
        "ffprobe",
        ["-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-threads", "1", ...args],
        commandOptions({ forceKillAfter: STOP_GRACE }),
      ),
    );

    // ffprobe can exit successfully after reporting invalid H.264 or truncated packets.
    const [result, status] = yield* Effect.all(
      [
        read(child.stdout),
        child.exitCode,
        child.stderr.pipe(Stream.runForEach(() => Effect.fail(invalid("Unreadable GPU video.")))),
      ],
      { concurrency: 3 },
    );

    if (Number(status) !== 0) return yield* invalid("Could not probe GPU video.");

    return result;
  },
  Effect.scoped,
  Effect.catchTag("PlatformError", (error) => Effect.fail(spawnFailure("ffprobe")(error))),
);

export const gpuSegmentMetadata = (path: string, frames: number, entries: string) =>
  probe(
    [
      "-max_streams",
      "1",
      "-codec_whitelist",
      "h264",
      "-max_alloc",
      String(GPU_SEGMENT_BYTES),
      "-max_pixels",
      String(4096 * 4096),
      "-err_detect",
      "explode",
      "-read_intervals",
      `%+#${frames + 1}`,
      "-count_frames",
      "-show_entries",
      entries,
      "-show_data_hash",
      "sha256",
      "-of",
      "json=compact=1",
      path,
    ],
    (bytes) =>
      bytes.pipe(
        Stream.decodeText(),
        Stream.runFoldEffect(
          () => "",
          (output, chunk) =>
            output.length + chunk.length > 512 * 1024
              ? Effect.fail(invalid("Excessive GPU segment metadata."))
              : Effect.succeed(output + chunk),
        ),
      ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(invalid("GPU segment probe timed out.")),
    }),
  );

export const verifyGpuClock = Effect.fn("composition.verifyGpuClock")(function* (
  path: string,
  frames: number,
  den: number,
) {
  const count = yield* probe(
    [
      "-nofind_stream_info",
      "-select_streams",
      "v:0",
      "-show_entries",
      "packet=pts,dts,duration",
      "-of",
      "csv=p=0",
      path,
    ],
    (bytes) =>
      bytes.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runFoldEffect(
          () => 0,
          (index, line) =>
            index < frames && line === `${index * den},${index * den},${den}`
              ? Effect.succeed(index + 1)
              : Effect.fail(invalid(`Unexpected GPU video timestamp at frame ${index}.`)),
        ),
      ),
  );

  if (count !== frames)
    return yield* invalid(`Expected ${frames} GPU video packets, found ${count}.`);
});
