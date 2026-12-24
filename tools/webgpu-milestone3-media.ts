import { Console, Effect, Schema } from "effect";

import type { FrameRange } from "../src/core/composition.ts";
import { ffmpeg, probeStreams } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { detectOnsets } from "./render-parity-metrics.ts";
import { checkColors } from "./webgpu-milestone3-color.ts";
import { film, samples } from "./webgpu-milestone3-fixture.ts";
import {
  checkVideo,
  compare,
  features,
  frameSize,
  type FrameAt,
} from "./webgpu-milestone3-pixels.ts";

const timestamps = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      frames: Schema.Array(Schema.Struct({ best_effort_timestamp_time: Schema.FiniteFromString })),
    }),
  ),
);

const checkClock = Effect.fn("milestone3.checkClock")(function* (input: string, count: number) {
  const { frames } = yield* runChecked("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_frames",
    "-show_entries",
    "frame=best_effort_timestamp_time",
    "-of",
    "json",
    input,
  ]).pipe(Effect.flatMap(timestamps));

  if (frames.length !== count)
    return yield* failure(`Expected ${count} decoded frames, got ${frames.length}`);

  for (const [index, frame] of frames.entries()) {
    if (Math.abs(frame.best_effort_timestamp_time - index / 30) > 0.000001)
      return yield* failure(
        `Decoded frame ${index} has PTS ${frame.best_effort_timestamp_time}s, expected ${index}/30s`,
      );
  }
});

const readFrames = Effect.fn("milestone3.readFrames")(function* (
  file: string,
  frames: readonly number[],
) {
  const ws = yield* Workspace;
  const size = frames.length * frameSize;
  const rgb = yield* ws.peekBytes(yield* ws.regularFile(file), size + 1);

  if (rgb.length !== size) return yield* failure(`Expected ${size} RGB bytes, got ${rgb.length}`);

  return (frame: number) => {
    const index = frames.indexOf(frame);

    if (index < 0)
      throw failure(
        `Timeline frame ${frame} was not sampled in ${file}; available: ${frames.join(", ")}`,
      );

    return rgb.subarray(index * frameSize, (index + 1) * frameSize);
  };
});

export const readPreview = Effect.fn("milestone3.readPreview")(function* (color: boolean) {
  const ws = yield* Workspace;
  const file = ".check/preview.rgb";
  yield* ffmpeg([
    "-i",
    yield* ws.abs(".check/preview-%d.png"),
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    yield* ws.abs(file),
  ]);
  const at = yield* readFrames(file, samples);

  if (!color) {
    yield* checkVideo("preview", at);
    yield* features("preview", at);
  }

  return at;
});

export const verifyOutput = Effect.fn("milestone3.verifyOutput")(function* (
  output: string,
  preview: FrameAt,
  range: FrameRange,
  color: boolean,
) {
  const ws = yield* Workspace;
  const label = range.from === 0 ? "full" : "partial";
  const input = yield* ws.regularFile(output);
  const { streams, format } = yield* probeStreams(input);
  const video = streams?.find((s) => s.codec_type === "video");
  const audio = streams?.find((s) => s.codec_type === "audio");
  const count = range.until - range.from;
  const duration = count / 30;
  yield* Console.log(
    `${label} ffprobe: ${video?.codec_name} ${video?.width}x${video?.height}, ${video?.nb_frames} frames @ ${video?.avg_frame_rate}, ${audio?.codec_name}, duration v=${video?.duration}s a=${audio?.duration}s, start v=${video?.start_time}s a=${audio?.start_time}s`,
  );

  if (
    streams?.length !== 2 ||
    video?.codec_name !== "h264" ||
    audio?.codec_name !== "aac" ||
    video.width !== film.width ||
    video.height !== film.height ||
    Number(video.nb_frames) !== count ||
    video.avg_frame_rate !== "30/1" ||
    Number(video.duration) !== duration ||
    Number(audio.duration) !== duration ||
    Number(format?.duration) !== duration ||
    Number(video.start_time) !== 0 ||
    Number(audio.start_time) !== 0
  )
    return yield* failure(
      `${label}: expected exactly ${count} H.264 frames and ${duration}s of AAC from time 0`,
    );

  yield* checkClock(input, count);

  if (color) {
    yield* Console.log(
      `${label} ffprobe: output matrix=${video.color_space ?? "unspecified"}, range=${video.color_range ?? "unspecified"}`,
    );

    if (video.color_space !== "bt709" || video.color_range !== "tv")
      return yield* failure(`${label}: expected BT.709 matrix and TV range`);
  }

  const pcm = `.check/${label}.pcm`;
  const raw = `.check/${label}.rgb`;
  const selected = samples.filter((frame) => frame >= range.from && frame < range.until);
  const select = selected.map((frame) => `eq(n,${frame - range.from})`).join("+");
  const rgb = color ? "scale=flags=full_chroma_int+accurate_rnd,format=rgb24" : "format=rgb24";
  yield* ffmpeg([
    "-i",
    input,
    "-map",
    "0:v:0",
    "-vf",
    `select='${select}',${rgb}`,
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    yield* ws.abs(raw),
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-f",
    "s16le",
    yield* ws.abs(pcm),
  ]);
  const audioBytes = yield* ws.peekBytes(yield* ws.regularFile(pcm), (count * 1600 + 1024) * 2);

  if (audioBytes.length < count * 1600 * 2) return yield* failure(`${label}: short decoded audio`);

  const signal = Float64Array.from(
    new Int16Array(audioBytes.slice().buffer),
    (value) => value / 32768,
  );

  const onsets = detectOnsets(signal);
  const at = yield* readFrames(raw, selected);

  if (color) {
    if (onsets.length) return yield* failure(`${label}: expected silent color charts`);

    return yield* checkColors(label, selected, preview, at);
  }

  const errors = [19, 52].map(
    (frame, index) => ((onsets[index] ?? Number.NaN) - (frame - range.from) * 1600) / 48,
  );

  yield* Console.log(
    `${label} AAC onset offsets vs flashes at timeline 19,52: ${errors.map((ms) => ms.toFixed(3)).join(", ")} ms`,
  );

  if (onsets.length !== 2 || !errors.every((ms) => Math.abs(ms) < 5))
    return yield* failure(`${label}: expected exactly two audio hits aligned within 5 ms`);

  yield* checkVideo(label, at, selected);

  if (range.from === 0) yield* features(label, at);
  yield* compare(label, selected, preview, at);
});
