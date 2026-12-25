import { Console, Effect, Schema } from "effect";

import type { FrameRange } from "../src/core/composition.ts";
import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { rms } from "./render-parity-metrics.ts";
import { samples } from "./webgpu-milestone6-fixture.ts";
import { checkStamp, compare, frameBytes } from "./webgpu-milestone6-pixels.ts";

const probe = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      streams: Schema.Array(
        Schema.Struct({
          codec_name: Schema.String,
          time_base: Schema.String,
          start_pts: Schema.Int,
          duration_ts: Schema.Int,
          nb_frames: Schema.FiniteFromString,
          avg_frame_rate: Schema.String,
          width: Schema.optionalKey(Schema.Int),
          height: Schema.optionalKey(Schema.Int),
          sample_rate: Schema.optionalKey(Schema.String),
        }),
      ),
      format: Schema.Struct({ duration: Schema.FiniteFromString }),
      packets: Schema.Array(
        Schema.Struct({ codec_type: Schema.String, pts: Schema.Int, duration: Schema.Int }),
      ),
    }),
  ),
);

const clock = Effect.fn("milestone6.clock")(function* (
  label: string,
  input: string,
  count: number,
) {
  const { streams, packets, format } = yield* runChecked("ffprobe", [
    "-v",
    "error",
    "-of",
    "json",
    "-show_entries",
    "stream=codec_name,time_base,start_pts,duration_ts,nb_frames,avg_frame_rate,width,height,sample_rate:packet=codec_type,pts,duration:format=duration",
    input,
  ]).pipe(Effect.flatMap(probe));

  const video = streams.find((s) => s.codec_name === "h264");
  const audio = streams.find((s) => s.codec_name === "aac");
  const total = count * 1600;

  if (
    streams.length !== 2 ||
    video?.width !== 3840 ||
    video.height !== 2160 ||
    video.avg_frame_rate !== "30/1" ||
    video.nb_frames !== count ||
    video.time_base !== "1/30" ||
    video.start_pts !== 0 ||
    video.duration_ts !== count ||
    audio?.sample_rate !== "48000" ||
    audio.time_base !== "1/48000" ||
    audio.start_pts !== 0 ||
    audio.duration_ts !== total ||
    Math.abs(format.duration - count / 30) > 0.000001
  )
    return yield* failure(
      `${label}: expected ${count} UHD H.264 frames and ${total} AAC samples from zero`,
    );

  const pictures = packets
    .filter((p) => p.codec_type === "video")
    .toSorted((a, b) => a.pts - b.pts);

  const sound = packets.filter((p) => p.codec_type === "audio");

  if (pictures.length !== count || pictures.some((p, i) => p.pts !== i || p.duration !== 1))
    return yield* failure(`${label}: expected one H.264 picture at every 1/30 second`);

  // AAC can have a priming packet before zero.
  const audible = sound.filter((p) => p.pts >= 0);

  if (
    sound.length !== audio.nb_frames ||
    audible.length !== Math.ceil(total / 1024) ||
    audible.some((p, i) => p.pts !== i * 1024 || p.duration !== Math.min(1024, total - p.pts))
  )
    return yield* failure(`${label}: missing or mistimed AAC packets`);

  yield* Console.log(
    `${label}: 3840×2160 H.264, ${count} frames at 30/1, ${total} samples of 48 kHz AAC`,
  );
});

const read = Effect.fn("milestone6.read")(function* (file: string, size: number, padding = 0) {
  const ws = yield* Workspace;
  const data = yield* ws.peekBytes(yield* ws.regularFile(file), size + padding + 1);

  if (data.length < size || data.length > size + padding)
    return yield* failure(
      `Unexpected decoded length for ${file}: ${data.length}, expected ${size} + up to ${padding}`,
    );

  return data;
});

const raw = ["-fps_mode", "passthrough", "-f", "rawvideo"];

export const verifyOutput = Effect.fn("milestone6.verifyOutput")(function* (
  file: string,
  range: FrameRange,
  truth: readonly number[],
) {
  const ws = yield* Workspace;
  const input = yield* ws.regularFile(file);
  const label = `[${range.from},${range.until})`;
  const count = range.until - range.from;
  const selected = samples.filter((frame) => frame >= range.from && frame < range.until);

  if (!selected.length || truth.length !== 330)
    return yield* failure(`${label}: missing sample or truth`);
  yield* clock(label, input, count);
  yield* ws.safeDirectory(".check");
  const dir = `.check/oracle-${range.from}-${range.until}`;

  const claimed = yield* Effect.acquireRelease(ws.claimFolder(dir), (created) =>
    created ? ws.remove(dir).pipe(Effect.orDie) : Effect.void,
  );

  if (!claimed) return yield* failure(`${label}: oracle directory in use`);
  const select = selected.map((frame) => `eq(n,${frame - range.from})`).join("+");
  const stamps = `${dir}/stamps.gray`;
  const frames = `${dir}/samples.rgb`;
  const audio = `${dir}/mix.pcm`;
  yield* ffmpeg([
    "-xerror",
    "-threads",
    "4",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-vf",
    "crop=iw:8:0:ih/24-4,scale=12:1:flags=area,format=gray",
    ...raw,
    yield* ws.abs(stamps),
    "-map",
    "0:v:0",
    "-vf",
    `select='${select}',scale=640:360:flags=area+accurate_rnd+full_chroma_int,format=rgb24`,
    ...raw,
    yield* ws.abs(frames),
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-f",
    "s16le",
    yield* ws.abs(audio),
  ]);

  const levels = yield* read(stamps, count * 12);

  for (let i = 0; i < count; i++) {
    const frame = range.from + i;
    yield* checkStamp(
      `${label} frame ${frame}`,
      levels.subarray(i * 12, i * 12 + 12),
      truth[frame] ?? Number.NaN,
    );
  }

  const pcm = yield* read(audio, count * 3200, 1023 * 2);

  const signal = Float64Array.from(
    new Int16Array(pcm.buffer, pcm.byteOffset, count * 1600),
    (v) => v / 32768,
  );

  for (let start = 0; start < signal.length; start += 4800) {
    const level = rms(signal, start, start + 4800);

    if (Math.abs(level * 16 * Math.SQRT2 - 1) > 0.12)
      return yield* failure(`${label}: unexpected bed level ${level} at sample ${start}`);
  }

  yield* Console.log(`${label}: all ${count} source stamps and decoded music verified`);
  const data = yield* read(frames, selected.length * frameBytes);
  const pictures = [];
  const image = `${dir}/preview.rgb`;

  for (const [i, frame] of selected.entries()) {
    const path = yield* ws.regularFile(`.check/preview-${frame}.png`);
    yield* ffmpeg(["-xerror", "-i", path, "-pix_fmt", "rgb24", ...raw, yield* ws.abs(image)]);
    const preview = yield* read(image, frameBytes);

    pictures.push({ frame, preview, decoded: data.subarray(i * frameBytes, (i + 1) * frameBytes) });
  }

  yield* compare(label, pictures, truth);
}, Effect.scoped);
