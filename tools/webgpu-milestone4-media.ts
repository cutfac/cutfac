import { Console, Effect, Schema } from "effect";

import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { decodeBarcode, detectOnsets, rms } from "./render-parity-metrics.ts";
import { film, partial } from "./webgpu-milestone4-fixture.ts";
import {
  checkPictures,
  checkStrips,
  compare,
  frameBytes,
  samples,
  stripBytes,
} from "./webgpu-milestone4-pixels.ts";

const probe = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      streams: Schema.Array(
        Schema.Struct({
          index: Schema.Int,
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
        Schema.Struct({
          stream_index: Schema.Int,
          pts: Schema.Int,
          dts: Schema.Int,
          duration: Schema.Int,
        }),
      ),
    }),
  ),
);

const clock = Effect.fn("milestone4.clock")(function* (
  label: string,
  input: string,
  frames: number,
  total: number,
) {
  const { streams, packets, format } = yield* runChecked("ffprobe", [
    "-v",
    "error",
    "-of",
    "json",
    "-show_entries",
    "stream=index,codec_name,time_base,start_pts,duration_ts,nb_frames,avg_frame_rate,width,height,sample_rate:packet=stream_index,pts,dts,duration:format=duration",
    input,
  ]).pipe(Effect.flatMap(probe));

  const video = streams.find((s) => s.codec_name === "h264");
  const audio = streams.find((s) => s.codec_name === "aac");

  if (
    streams.length !== 2 ||
    video?.width !== film.width ||
    video.height !== film.height ||
    video.avg_frame_rate !== "30000/1001" ||
    video.nb_frames !== frames ||
    video.time_base !== "1/30000" ||
    video.start_pts !== 0 ||
    video.duration_ts !== frames * 1001 ||
    audio?.sample_rate !== "48000" ||
    audio.time_base !== "1/48000" ||
    audio.start_pts !== 0 ||
    audio.duration_ts !== total ||
    Math.abs(format.duration - total / 48000) > (frames === 1 ? 1 / 48000 : 0.000001)
  )
    return yield* failure(
      `${label}: expected ${frames} frames at 30000/1001 and ${total} samples from zero; ${JSON.stringify(streams)}, duration ${format.duration}`,
    );

  const pictures = packets.filter((p) => p.stream_index === video.index);
  const sound = packets.filter((p) => p.stream_index === audio.index);

  // Native FFmpeg AAC writes one packet of encoder delay before presentation time zero.
  if (
    pictures.length !== frames ||
    sound.length !== Math.ceil(total / 1024) + 1 ||
    sound.length !== audio.nb_frames
  )
    return yield* failure(
      `${label}: incorrect packet counts: ${pictures.length} H.264, ${sound.length} AAC`,
    );

  for (const [i, p] of pictures.entries()) {
    if (p.pts !== i * 1001 || p.dts !== p.pts || p.duration !== 1001)
      return yield* failure(`${label}: incorrect H.264 packet ${i}: ${JSON.stringify(p)}`);
  }

  for (const [i, p] of sound.entries()) {
    const start = (i - 1) * 1024;

    if (p.pts !== start || p.dts !== start || p.duration !== Math.min(1024, total - start))
      return yield* failure(`${label}: incorrect AAC packet ${i}: ${JSON.stringify(p)}`);
  }
});

const sync = Effect.fn("milestone4.sync")(function* (
  label: string,
  pcm: Uint8Array,
  total: number,
  flashes: readonly number[],
  louder: boolean,
) {
  if (pcm.length < total * 2 || pcm.length >= (total + 1024) * 2)
    return yield* failure(
      `${label}: decoded ${pcm.length / 2} samples, expected ${total} plus AAC padding`,
    );

  const signal = Float64Array.from(
    new Int16Array(pcm.buffer, pcm.byteOffset, total),
    (v) => v / 32768,
  );

  const hits = detectOnsets(signal, { threshold: 0.2, silenceSamples: 2400 });

  const offsets = flashes.map(
    (frame, i) => Math.abs((hits[i] ?? Number.NaN) - Math.round(frame * 1601.6)) / 48,
  );

  const worst = Math.max(...offsets);

  if (hits.length !== flashes.length || !(worst < 5))
    return yield* failure(
      `${label}: ${hits.length} hits, ${flashes.length} flashes, worst sync ${worst} ms`,
    );
  // Measure the music between hits; sine source peak 1/8, independent of the clip track.
  const expected = (louder ? 0.64 : 0.16) / (8 * Math.SQRT2);
  const bed = rms(signal, 4800, 14400);

  if (!(Math.abs(bed / expected - 1) < 0.1))
    return yield* failure(`${label}: expected music RMS ${expected}, heard ${bed}`);
  yield* Console.log(
    `${label}: ${total} samples, ${hits.length} flashes, max sync error ${worst.toFixed(3)} ms, bed RMS ${bed.toFixed(4)}`,
  );
});

const read = Effect.fn("milestone4.read")(function* (file: string, size: number) {
  const ws = yield* Workspace;
  const bytes = yield* ws.peekBytes(yield* ws.regularFile(file), size + 1);

  if (bytes.length !== size)
    return yield* failure(`${file}: expected ${size} bytes, saw ${bytes.length}`);
  yield* ws.remove(file);

  return bytes;
});

const decode = Effect.fn("milestone4.decode")(function* (
  label: "cold" | "warm" | "partial" | "edited" | "clean" | "audio" | "model",
) {
  const ws = yield* Workspace;
  const input = yield* ws.regularFile(`.check/${label}.mp4`);
  const { from, until } = label === "partial" ? partial : { from: 0, until: 900 };
  const count = until - from;
  const total = (count * 8008) / 5;
  yield* clock(label, input, count, total);

  const selected = samples.filter((frame) => frame >= from && frame < until);
  const select = selected.map((frame) => `eq(n,${frame - from})`).join("+");
  const raw = ["-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo"];
  const strips = ".check/clock.rgb";
  const frames = ".check/sample.rgb";
  const audio = ".check/mix.pcm";
  yield* ffmpeg([
    "-xerror",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-vf",
    "crop=384:36:0:0,scale=48:36:flags=area",
    ...raw,
    yield* ws.abs(strips),
    "-map",
    "0:v:0",
    "-vf",
    `select='${select}'`,
    ...raw,
    yield* ws.abs(frames),
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-f",
    "s16le",
    yield* ws.abs(audio),
  ]);
  const flashes = yield* checkStrips(label, yield* read(strips, count * stripBytes), from);
  const pcm = yield* ws.peekBytes(yield* ws.regularFile(audio), (total + 1024) * 2);
  yield* ws.remove(audio);
  yield* sync(label, pcm, total, flashes, label === "audio" || label === "model");

  const rgb = yield* read(frames, selected.length * frameBytes);

  const pictures = new Map(
    selected.map(
      (frame, i) => [frame, rgb.subarray(i * frameBytes, (i + 1) * frameBytes)] as const,
    ),
  );

  yield* checkPictures(
    label,
    pictures,
    !["cold", "warm", "partial"].includes(label),
    label === "model",
  );

  return pictures;
});

const decodeStill = Effect.fn("milestone4.decodeStill")(function* () {
  const ws = yield* Workspace;
  const input = yield* ws.regularFile(".check/still.mp4");
  const file = ".check/still.rgb";
  const frame = 465;
  const total = Math.round((frame + 1) * 1601.6) - Math.round(frame * 1601.6);
  yield* clock("still", input, 1, total);
  yield* ffmpeg([
    "-xerror",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-pix_fmt",
    "rgb24",
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    yield* ws.abs(file),
  ]);
  const rgb = yield* read(file, frameBytes);
  const source = decodeBarcode(rgb, film.width, film.height);

  if (source !== 119) return yield* failure(`still frame ${frame}: source ${source}, expected 119`);

  return new Map([[frame, rgb]]);
});

export const verifyIncremental = Effect.fn("milestone4.verifyIncremental")(function* () {
  const cold = yield* decode("cold");
  yield* compare("still vs cold frame 465", cold, yield* decodeStill());
  yield* compare("warm vs cold", cold, yield* decode("warm"));
  yield* compare("partial vs cold", cold, yield* decode("partial"));
  const edited = yield* decode("edited");
  yield* compare("edit vs cold", cold, edited, 3);
  yield* compare("edit vs clean", edited, yield* decode("clean"));
  yield* compare("audio vs edit", edited, yield* decode("audio"));
  yield* compare("model vs edit", edited, yield* decode("model"), 5);
});
