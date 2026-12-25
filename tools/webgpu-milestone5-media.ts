import { Console, Effect, Schema } from "effect";

import type { FrameRange } from "../src/core/composition.ts";
import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { decodeBarcode, detectOnsets } from "./render-parity-metrics.ts";
import {
  checkPictures,
  checkStrips,
  compare,
  frameBytes,
  samples,
  stripBytes,
  type Pictures,
} from "./webgpu-milestone4-pixels.ts";
import {
  baseColor,
  choice,
  clip,
  colors,
  Deliverable,
  Evidence,
  output,
  rangeOutput,
  still,
} from "./webgpu-milestone5-fixture.ts";

const Probe = Schema.fromJsonString(
  Schema.Struct({
    streams: Schema.Array(
      Schema.Struct({
        codec_name: Schema.String,
        time_base: Schema.String,
        start_pts: Schema.Int,
        duration_ts: Schema.Int,
        nb_frames: Schema.FiniteFromString,
        width: Schema.optionalKey(Schema.Int),
        height: Schema.optionalKey(Schema.Int),
        sample_rate: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

const probe = Effect.fn("milestone5.probe")(function* (file: string, range: FrameRange) {
  const count = range.until - range.from;
  const audioSamples = Math.round(range.until * 1601.6) - Math.round(range.from * 1601.6);

  const { streams } = yield* runChecked("ffprobe", [
    "-v",
    "error",
    "-of",
    "json",
    "-show_entries",
    "stream=codec_name,time_base,start_pts,duration_ts,nb_frames,width,height,sample_rate",
    file,
  ]).pipe(Effect.flatMap(Schema.decodeEffect(Probe)));

  const video = streams.find((s) => s.codec_name === "h264");
  const audio = streams.find((s) => s.codec_name === "aac");

  if (
    streams.length !== 2 ||
    video?.width !== 384 ||
    video.height !== 216 ||
    video.time_base !== "1/30000" ||
    video.start_pts !== 0 ||
    video.nb_frames !== count ||
    video.duration_ts !== count * 1001 ||
    audio?.sample_rate !== "48000" ||
    audio.time_base !== "1/48000" ||
    audio.start_pts !== 0 ||
    audio.duration_ts !== audioSamples
  )
    return yield* failure("Expected frame-accurate H.264 and 48 kHz AAC from zero");

  return audioSamples;
});

const raw = ["-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo"];

const bytes = Effect.fn("milestone5.bytes")(function* (file: string, size: number) {
  const ws = yield* Workspace;
  const data = yield* ws.peekBytes(yield* ws.regularFile(file), size + 1);

  if (data.length !== size) return yield* failure("Unexpected decoded frame count");
  yield* ws.remove(file);

  return data;
});

const decode = Effect.fn("milestone5.decode")(function* (
  file: string,
  range: FrameRange,
  master = false,
) {
  const ws = yield* Workspace;
  const input = yield* ws.regularFile(file);
  const total = yield* probe(input, range);
  const selected = samples.filter((n) => n >= range.from && n < range.until);
  const select = selected.map((n) => `eq(n,${n - range.from})`).join("+");
  yield* ffmpeg([
    "-xerror",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-vf",
    "crop=384:36:0:0,scale=48:36:flags=area",
    ...raw,
    yield* ws.abs(".check/strips.rgb"),
    "-map",
    "0:v:0",
    "-vf",
    `select='${select}'`,
    ...raw,
    yield* ws.abs(".check/samples.rgb"),
    ...(master
      ? [
          "-map",
          "0:a:0",
          "-ac",
          "1",
          "-ar",
          "48000",
          "-f",
          "s16le",
          yield* ws.abs(".check/mix.pcm"),
        ]
      : []),
  ]);
  const strips = yield* bytes(".check/strips.rgb", (range.until - range.from) * stripBytes);
  const flashes = yield* checkStrips("MCP", strips, range.from);

  if (master) {
    const pcm = yield* ws.peekBytes(yield* ws.regularFile(".check/mix.pcm"), (total + 1024) * 2);

    if (pcm.length < total * 2 || pcm.length >= (total + 1024) * 2)
      return yield* failure("Unexpected decoded AAC length");

    const signal = Float64Array.from(
      new Int16Array(pcm.buffer, pcm.byteOffset, total),
      (v) => v / 32768,
    );

    const onsets = detectOnsets(signal, { threshold: 0.2, silenceSamples: 2400 });

    if (
      !flashes.length ||
      onsets.length !== flashes.length ||
      flashes.some((n, i) => Math.abs((onsets[i] ?? -1) - Math.round(n * 1601.6)) >= 240)
    )
      return yield* failure("Mixed AAC does not match the footage flashes within 5 ms");
    yield* Console.log(
      `Master: 900 H.264 frames at 30000/1001, ${total} AAC samples, ${flashes.length} synchronized flashes`,
    );
  }

  const data = yield* bytes(".check/samples.rgb", selected.length * frameBytes);

  return new Map(
    selected.map((n, i) => [n, data.subarray(i * frameBytes, (i + 1) * frameBytes)] as const),
  );
});

const image = Effect.fn("milestone5.image")(function* (file: string, source: number) {
  const ws = yield* Workspace;
  yield* ffmpeg([
    "-xerror",
    "-i",
    yield* ws.regularFile(`.check/${file}`),
    "-vf",
    "scale=384:216:flags=area",
    ...raw,
    yield* ws.abs(".check/image.rgb"),
  ]);
  const data = yield* bytes(".check/image.rgb", frameBytes);

  if (decodeBarcode(data, 384, 216) !== source)
    return yield* failure("Attachment or review image came from the wrong source frame");

  return data;
});

function pixel(data: Uint8Array, x: number, y: number) {
  const at = (384 * y + x) * 3;

  return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0] as const;
}

function near(data: Uint8Array, x: number, y: number, hex: string) {
  return pixel(data, x, y).every(
    (value, i) => Math.abs(value - Number.parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16)) < 46,
  );
}

const marked = Effect.fn("milestone5.marked")(function* (
  data: Uint8Array,
  color: string,
  local: number,
) {
  if (!near(data, Math.round(226 + (local * 112) / 89), 66, color))
    return yield* failure("Expected the moving marker from the selected revision");
  const [r, g, b] = pixel(data, 90, 104);

  if (
    !near(data, 26, 68, "#ff1030") ||
    !(b > 110 && b > r + 45 && b > g + 15) ||
    !near(data, 90, 126, "#ffef08")
  )
    return yield* failure("Expected a red backing behind the GLB with a yellow bar above it");
});

const selection = Effect.fn("milestone5.selection")(function* (pictures: Pictures, color: string) {
  for (const [n, data] of pictures) {
    yield* marked(data, color, n - clip.from);
  }
});

export const verifyMedia = Effect.fn("milestone5.verifyMedia")(function* (dir: string) {
  const ws = yield* Workspace;

  const { frame, takes } = yield* ws
    .readText(".check/takes.json")
    .pipe(Effect.flatMap(Schema.decodeEffect(Evidence)));

  const full = yield* ws
    .readText(".check/full.json")
    .pipe(Effect.flatMap(Schema.decodeEffect(Deliverable)));

  const master = `${dir}/${output}`;

  if ((yield* ws.digest(master)) !== full.digest)
    return yield* failure("Published master digest changed");
  const pictures = yield* decode(master, { from: 0, until: 900 }, true);
  yield* checkPictures("Selected master", pictures, false, false);
  const selected = pictures.get(still.from);

  if (!selected) return yield* failure("Missing marked master frame");
  yield* marked(selected, choice.color, 45);
  const attachment = yield* image("marked.png", 112);
  yield* marked(attachment, baseColor, 45);

  if (!near(attachment, 238, 68, "#ff0000") || !near(attachment, 315, 42, "#ff0000"))
    return yield* failure("Missing red region on the unpublished attachment");
  yield* selection(yield* decode(".check/attachment.mp4", clip), baseColor);
  yield* Console.log(
    "Marked PNG and 90-frame attachment: unpublished colors, selection outline and source timing verified",
  );

  for (const [index, take] of colors.entries()) {
    const result = takes[index];

    if (!result) return yield* failure("Missing take receipt");
    const file = `${dir}/${rangeOutput(result.revision, clip)}`;

    if ((yield* ws.digest(file)) !== result.digest)
      return yield* failure("Saved take digest changed");
    const frames = yield* decode(file, clip);
    yield* selection(frames, take.color);

    for (const [i, local] of [0, 45, 87].entries()) {
      const rgb = yield* image(`${take.label}-${i}.jpg`, 67 + local);
      yield* marked(rgb, take.color, local);
    }

    if (take === choice) yield* compare("Chosen clip vs master", pictures, frames);
  }

  const file = `${dir}/${rangeOutput(frame.revision, still)}`;

  if ((yield* ws.digest(file)) !== frame.digest) return yield* failure("Warm frame digest changed");
  const single = yield* decode(file, still);
  yield* selection(single, choice.color);
  yield* compare("One-frame MP4 vs master", pictures, single);
  yield* marked(yield* image("still-0.jpg", 112), choice.color, 45);
  yield* image("master-0.jpg", 11);
  yield* marked(yield* image("master-1.jpg", 112), choice.color, 45);
  yield* image("master-2.jpg", 119);
  yield* Console.log(
    "Three distinct takes, clip-relative reviews, GLB motion, layer order, grade, captions and image verified",
  );
});
