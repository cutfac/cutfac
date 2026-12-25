import { Console, Effect } from "effect";

import { defineVideo, type Composition } from "../src/core/composition.ts";
import { ffmpeg, probeStreams } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";

const repeats = 216;

const fps = 40;

const seconds = repeats * 3;

export const largeFilm: Composition = defineVideo({
  version: 1,
  output: "milestone.mp4",
  width: 1920,
  height: 1080,
  fps: { num: fps, den: 1 },
  scenes: Array.from({ length: repeats }, (_, index) => ({
    id: `repeat-${index}`,
    frames: 3 * fps,
    video: { src: "grain.mp4" },
    background: "#000000",
    grade: { saturation: 0.8 },
    layers: [],
  })),
});

export const seedLarge = Effect.fn("milestone4.seedLarge")(function* (dir: string) {
  const ws = yield* Workspace;
  yield* ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `testsrc2=s=1920x1080:r=${fps}:d=3`,
    "-vf",
    "noise=alls=32:allf=t+u:all_seed=27",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "17",
    "-bf",
    "0",
    "-g",
    String(fps),
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    yield* ws.abs(`${dir}/grain.mp4`),
  ]);
});

export const verifyLarge = Effect.fn("milestone4.verifyLarge")(function* (file: string) {
  const ws = yield* Workspace;
  const input = yield* ws.regularFile(file);
  const { size } = yield* ws.stat(file);
  const mib = size / (1024 * 1024);

  if (mib <= 512) return yield* failure(`Large export reached only ${mib.toFixed(2)} MiB`);
  const { streams, format } = yield* probeStreams(input);
  const video = streams?.find((s) => s.codec_type === "video");
  const audio = streams?.find((s) => s.codec_type === "audio");

  if (
    streams?.length !== 2 ||
    video?.codec_name !== "h264" ||
    audio?.codec_name !== "aac" ||
    video.width !== largeFilm.width ||
    video.height !== largeFilm.height ||
    video.avg_frame_rate !== `${fps}/1` ||
    Number(video.nb_frames) !== seconds * fps ||
    Number(video.start_time) !== 0 ||
    Number(audio.start_time) !== 0 ||
    Number(video.duration) !== seconds ||
    Number(audio.duration) !== seconds ||
    Number(format?.duration) !== seconds
  )
    return yield* failure(
      `Expected ${seconds * fps} frames and ${seconds}s of AAC, got ${video?.nb_frames} frames and ${audio?.duration}s`,
    );

  const output = yield* runChecked("ffmpeg", [
    "-v",
    "error",
    "-xerror",
    "-sseof",
    "-1",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-fps_mode",
    "passthrough",
    "-progress",
    "pipe:1",
    "-f",
    "null",
    "-",
  ]);

  if (!output.split("\n").includes(`frame=${fps}`))
    return yield* failure(`Could not decode all ${fps} frames in final second`);
  yield* Console.log(
    `Large export: ${mib.toFixed(2)} MiB, ${seconds}s, ${seconds * fps} frames, final second decoded`,
  );
});
